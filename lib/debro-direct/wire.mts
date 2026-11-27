/**
 * Structural inspection and safe normalization of a wallet's signing response.
 *
 * This module performs no cryptography: a nonzero signature slot and an
 * unchanged message only prove that the response is structurally plausible.
 * Ed25519 verification happens in `wallet/signature.mts` against the exact
 * original message and the expected signer's public key. Callers must only
 * treat a response as usable after that verification succeeds.
 *
 * Some sign-only wallets return a bare 64-byte Ed25519 signature instead of a
 * signed wire transaction. That is not broadcastable until the exact original
 * message bytes are reattached (see `buildSignedWire`). This parses the wire
 * header only and never imports either Kit major version.
 *
 * Diagnostics here contain structural facts only: no signature bytes, no full
 * transaction bytes and no base64/hex encodings of either.
 */

import { base58Decode, base58Encode } from "./address.mts";

export type SignedWireKind = "structurally-valid" | "raw-64-byte-signature" | "invalid";
export type WireInvalidReason =
  | "none"
  | "raw-signature"
  | "signature-count"
  | "too-short"
  | "zero-signature"
  | "version"
  | "message-mismatch";

export type ResponseContainer =
  | "uint8array" | "arraybuffer" | "number-array" | "string" | "object" | "null" | "unknown";

export interface WireInspection {
  readonly kind: SignedWireKind;
  /** Base58 of the single signature slot, when present. Not a verified signature. */
  readonly signature: string | null;
  /** Whether the returned message bytes equal the compiled unsigned message. */
  readonly messageMatchesUnsigned: boolean;
  /** Structural inspection never claims cryptographic verification. */
  readonly cryptographicallyVerified: false;
  readonly byteLength: number;
  /** Closed reason code for an `invalid` classification. */
  readonly reason: WireInvalidReason;
}

/** Non-secret structural facts about an untrusted wallet response. */
export interface WireDiagnostic {
  readonly container: ResponseContainer;
  readonly byteLength: number | null;
  readonly textLength: number | null;
  readonly exact64: boolean;
  readonly signatureCount: number | null;
  readonly hasV0Header: boolean | null;
  readonly messageMatchesUnsigned: boolean | null;
  readonly parser: SignedWireKind | "not-decodable";
  readonly reason: WireInvalidReason | "unsupported-container";
}

function containerOf(value: unknown): ResponseContainer {
  if (value === null) return "null";
  if (value instanceof Uint8Array) return "uint8array";
  if (value instanceof ArrayBuffer) return "arraybuffer";
  if (Array.isArray(value)) {
    return value.every((item) => typeof item === "number" && Number.isInteger(item) && item >= 0 && item <= 255)
      ? "number-array" : "object";
  }
  if (typeof value === "string") return "string";
  if (typeof value === "object") return "object";
  return "unknown";
}

function byteLengthOf(value: unknown, container: ResponseContainer): number | null {
  if (container === "uint8array" || container === "arraybuffer" || container === "number-array") {
    return (value as { readonly byteLength?: number; readonly length?: number }).byteLength ??
      (value as { readonly length?: number }).length ?? null;
  }
  return null;
}

function looksLikeResponse(bytes: Uint8Array | null): bytes is Uint8Array {
  if (!bytes) return false;
  if (bytes.length === 64) return true;
  return bytes.length > 65 && readCompactU16(bytes, 0) === 1 && isVersionedV0Message(bytes.subarray(65));
}

function decodeText(value: string): Uint8Array | null {
  // Privy/Wallet Standard responses are byte arrays. A few sign-only providers
  // still return base64 or base58 text. Both alphabets overlap, so try each and
  // prefer the decoding that actually looks like a signed response. Encoding
  // alone is never evidence: Ed25519 verification still decides acceptance.
  let base64: Uint8Array | null = null;
  try {
    if (/^[A-Za-z0-9+/]+={0,2}$/u.test(value) && value.length % 4 === 0) {
      const binary = atob(value);
      base64 = Uint8Array.from(binary, (character) => character.charCodeAt(0));
      if (looksLikeResponse(base64)) return base64;
    }
  } catch { /* fall through to base58 */ }
  const base58 = base58Decode(value);
  if (looksLikeResponse(base58)) return base58;
  return base64 ?? base58;
}

/**
 * Normalize a wallet response to bytes. Unsupported containers return null;
 * no normalization step modifies transaction contents.
 */
export function normalizeResponseBytes(value: unknown): Uint8Array | null {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (Array.isArray(value) &&
      value.every((item) => typeof item === "number" && Number.isInteger(item) && item >= 0 && item <= 255)) {
    return Uint8Array.from(value);
  }
  if (typeof value === "string") return decodeText(value);
  return null;
}

/** Describe an untrusted response using only closed structural facts. */
export function describeWireResponse(value: unknown, unsigned: Uint8Array): WireDiagnostic {
  const container = containerOf(value);
  const byteLength = byteLengthOf(value, container);
  const textLength = typeof value === "string" ? value.length : null;
  const bytes = normalizeResponseBytes(value);
  const base: WireDiagnostic = {
    container,
    byteLength,
    textLength,
    exact64: bytes?.length === 64,
    signatureCount: bytes ? readCompactU16(bytes, 0) : null,
    hasV0Header: null,
    messageMatchesUnsigned: null,
    parser: "not-decodable",
    reason: "unsupported-container",
  };
  if (!bytes) return base;
  const result = inspectSignedWire(bytes, unsigned);
  const message = bytes.length > 65 ? bytes.subarray(65) : null;
  return {
    ...base,
    hasV0Header: message ? isVersionedV0Message(message) : false,
    messageMatchesUnsigned: result.kind === "structurally-valid",
    parser: result.kind,
    reason: result.reason,
  };
}

/** Decode the SDK's base64 wire bytes without importing a Kit codec. */
export function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function readCompactU16(bytes: Uint8Array, offset: number): number | null {
  let value = 0;
  let shift = 0;
  for (let index = 0; index < 3; index += 1) {
    const byte = bytes[offset + index];
    if (byte === undefined) return null;
    value += (byte & 0x7f) * 2 ** shift;
    if ((byte & 0x80) === 0) return value;
    shift += 7;
  }
  return null;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index += 1) {
    if (a[index] !== b[index]) return false;
  }
  return true;
}

function isVersionedV0Message(message: Uint8Array): boolean {
  // Solana encodes the version in the high bit of the first message byte; v0
  // is 0x80. There is no separate version byte in the wire format.
  const header = message[0];
  return header !== undefined && (header & 0x80) !== 0 && (header & 0x7f) === 0;
}

/**
 * Check only the structure of a wallet response: exactly one signature slot, a
 * non-empty slot and an unchanged v0 message. `unsigned` must be the exact byte
 * array produced by the SDK's `compileUnsignedTransaction` helper. This is not
 * Ed25519 verification and must never be described as such.
 *
 * A 64-byte response is reported as a raw signature so callers can decide
 * whether to reattach it to the exact message and verify it cryptographically.
 */
export function inspectSignedWire(signed: Uint8Array, unsigned: Uint8Array): WireInspection {
  const byteLength = signed.length;
  if (byteLength === 64) {
    return {
      kind: "raw-64-byte-signature",
      signature: base58Encode(signed),
      messageMatchesUnsigned: false,
      cryptographicallyVerified: false,
      byteLength,
      reason: "raw-signature",
    };
  }

  const unsignedCount = readCompactU16(unsigned, 0);
  const signedCount = readCompactU16(signed, 0);
  if (signedCount !== unsignedCount || signedCount === null || signedCount !== 1) {
    return invalid(signedCount, byteLength, "signature-count");
  }
  if (byteLength < 66) return invalid(signedCount, byteLength, "too-short");

  const signature = signed.subarray(1, 65);
  const allZero = signature.every((byte) => byte === 0);
  const signedMessage = signed.subarray(65);
  const unsignedMessage = unsigned.subarray(65);
  if (allZero) return invalid(signedCount, byteLength, "zero-signature");
  if (!isVersionedV0Message(signedMessage)) return invalid(signedCount, byteLength, "version");
  if (!sameBytes(signedMessage, unsignedMessage)) return invalid(signedCount, byteLength, "message-mismatch");

  return {
    kind: "structurally-valid",
    signature: base58Encode(signature),
    messageMatchesUnsigned: true,
    cryptographicallyVerified: false,
    byteLength,
    reason: "none",
  };
}

function invalid(
  signatureCount: number | null, byteLength: number, reason: WireInvalidReason,
): WireInspection {
  return {
    kind: "invalid",
    signature: null,
    messageMatchesUnsigned: false,
    cryptographicallyVerified: false,
    byteLength,
    reason,
  };
}

/**
 * Rebuild a broadcastable v0 wire from a raw 64-byte Ed25519 signature and the
 * EXACT original unsigned bytes. Only the single signature slot is filled; no
 * message byte is changed, reordered or recompiled.
 */
export function buildSignedWire(signature: Uint8Array, unsigned: Uint8Array): Uint8Array | null {
  if (signature.length !== 64 || unsigned.length < 66 || readCompactU16(unsigned, 0) !== 1 ||
    !isVersionedV0Message(unsigned.subarray(65)) ||
    unsigned.subarray(1, 65).some((byte) => byte !== 0)) return null;
  const wire = new Uint8Array(unsigned.length);
  wire[0] = 1;
  wire.set(signature, 1);
  wire.set(unsigned.subarray(65), 65);
  return wire;
}
