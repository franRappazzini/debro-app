/**
 * Read-only inspection of Privy's signTransaction response.
 *
 * A standard wallet returns a fully signed v0 wire transaction. Some sign-only
 * WalletConnect wallets instead return a bare 64-byte Ed25519 signature; that is
 * not a broadcastable transaction and must be reported as unsupported here.
 * This parses the wire header only and never imports either Kit major version.
 */

import { base58Encode } from "./address.mts";

export type SignedWireKind = "signed-v0-transaction" | "raw-64-byte-signature" | "invalid";

export interface WireInspection {
  readonly kind: SignedWireKind;
  /** Base58 of the single transaction signature, when present. */
  readonly signature: string | null;
  /** Whether the signed message bytes equal the compiled unsigned message. */
  readonly messageMatchesUnsigned: boolean;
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
 * Verify that a signed response keeps the compiled v0 message intact and adds a
 * single non-empty signature. `unsigned` is the exact byte array produced by the
 * SDK's `compileUnsignedTransaction` helper.
 */
export function inspectSignedWire(signed: Uint8Array, unsigned: Uint8Array): WireInspection {
  const byteLength = signed.length;
  if (byteLength === 64) {
    return {
      kind: "raw-64-byte-signature",
      signature: base58Encode(signed),
      messageMatchesUnsigned: false,
      byteLength,
    };
  }

  const unsignedCount = readCompactU16(unsigned, 0);
  const signedCount = readCompactU16(signed, 0);
  if (unsignedCount !== 1 || signedCount !== 1 || byteLength < 66) {
    return { kind: "invalid", signature: null, messageMatchesUnsigned: false, byteLength };
  }

  const signature = signed.subarray(1, 65);
  const allZero = signature.every((byte) => byte === 0);
  const signedMessage = signed.subarray(65);
  const unsignedMessage = unsigned.subarray(65);
  const messageMatchesUnsigned =
    isVersionedV0Message(signedMessage) && sameBytes(signedMessage, unsignedMessage);

  return {
    kind: allZero || !messageMatchesUnsigned ? "invalid" : "signed-v0-transaction",
    signature: base58Encode(signature),
    messageMatchesUnsigned,
    byteLength,
  };
}
