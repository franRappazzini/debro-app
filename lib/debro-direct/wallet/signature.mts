/**
 * Client-side Ed25519 verification for DeBro Direct signing responses.
 *
 * Uses the installed @solana/kit `verifySignature` (WebCrypto Ed25519) and the
 * browser's `crypto.subtle.importKey`. No new dependency, no private key and no
 * signing happens here: the wallet signs, this module only checks the result
 * against the expected signer and the EXACT original message bytes.
 */

import { signatureBytes, verifySignature } from "@solana/kit";
import { base58Decode } from "../address.mts";

/** Import a 32-byte Solana address as a WebCrypto Ed25519 verification key. */
export async function importSignerKey(address: string): Promise<CryptoKey | null> {
  const bytes = base58Decode(address);
  if (!bytes || bytes.length !== 32) return null;
  try {
    return await crypto.subtle.importKey("raw", Uint8Array.from(bytes), { name: "Ed25519" }, false, ["verify"]);
  } catch {
    return null;
  }
}

/**
 * Verify a 64-byte signature over the exact message signed by the expected
 * signer. Any malformed input fails closed (returns false).
 */
export async function verifyEd25519(
  signature: Uint8Array,
  message: Uint8Array,
  signer: string,
): Promise<boolean> {
  if (signature.length !== 64) return false;
  const key = await importSignerKey(signer);
  if (!key) return false;
  try {
    return await verifySignature(key, signatureBytes(signature), message);
  } catch {
    return false;
  }
}

/**
 * Extract the signature slot from a structurally valid signed v0 wire. Returns
 * null for any other shape; structural inspection happens in `wire.mts`.
 */
export function signatureFromWire(wire: Uint8Array): Uint8Array | null {
  if (wire.length < 66 || wire[0] !== 1) return null;
  const signature = wire.subarray(1, 65);
  return signature.some((byte) => byte !== 0) ? signature : null;
}
