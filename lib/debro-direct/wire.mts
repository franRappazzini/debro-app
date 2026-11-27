/**
 * Read-only structural inspection of a wallet's signed-transaction response.
 *
 * This module performs no cryptography: a nonzero signature slot and an
 * unchanged message only prove the response is structurally plausible. Real
 * Ed25519 verification happens in `wallet/signature.mts` against the exact
 * original message and the expected signer's public key. Callers must only
 * treat a response as usable after that verification succeeds.
 *
 * Some sign-only wallets return a bare 64-byte Ed25519 signature instead of a
 * signed wire transaction. That is not broadcastable until the exact original
 * message bytes are reattached (see `buildSignedWire`). This parses the wire
 * header only and never imports either Kit major version.
 */

import { base58Encode } from "./address.mts";

export type SignedWireKind = "structurally-valid" | "raw-64-byte-signature" | "invalid";

export interface WireInspection {
  readonly kind: SignedWireKind;
  /** Base58 of the single signature slot, when present. Not a verified signature. */
  readonly signature: string | null;
  /** Whether the returned message bytes equal the compiled unsigned message. */
  readonly messageMatchesUnsigned: boolean;
  /** Structural inspection never claims cryptographic verification. */
  readonly cryptographicallyVerified: false;
  readonly byteLength: number;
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
    };
  }

  const unsignedCount = readCompactU16(unsigned, 0);
  const signedCount = readCompactU16(signed, 0);
  if (unsignedCount !== 1 || signedCount !== 1 || byteLength < 66) {
    return {
      kind: "invalid",
      signature: null,
      messageMatchesUnsigned: false,
      cryptographicallyVerified: false,
      byteLength,
    };
  }

  const signature = signed.subarray(1, 65);
  const allZero = signature.every((byte) => byte === 0);
  const signedMessage = signed.subarray(65);
  const unsignedMessage = unsigned.subarray(65);
  const messageMatchesUnsigned =
    isVersionedV0Message(signedMessage) && sameBytes(signedMessage, unsignedMessage);

  return {
    kind: allZero || !messageMatchesUnsigned ? "invalid" : "structurally-valid",
    signature: base58Encode(signature),
    messageMatchesUnsigned,
    cryptographicallyVerified: false,
    byteLength,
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
