/**
 * Small base58 helpers shared by the integration boundary. They deliberately
 * avoid @solana/kit so client components do not need either Kit major version.
 */

const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const ZERO = BigInt(0);
const FIFTY_EIGHT = BigInt(58);
const TWO_FIFTY_SIX = BigInt(256);

export function base58Encode(bytes: Uint8Array): string {
  let value = ZERO;
  for (const byte of bytes) value = value * TWO_FIFTY_SIX + BigInt(byte);
  let encoded = "";
  while (value > ZERO) {
    encoded = ALPHABET[Number(value % FIFTY_EIGHT)] + encoded;
    value /= FIFTY_EIGHT;
  }
  let leadingZeros = 0;
  for (const byte of bytes) {
    if (byte !== 0) break;
    leadingZeros += 1;
  }
  return "1".repeat(leadingZeros) + encoded;
}

export function base58Decode(value: string): Uint8Array | null {
  if (typeof value !== "string" || value.length === 0) return null;
  let number = ZERO;
  for (const character of value) {
    const index = ALPHABET.indexOf(character);
    if (index < 0) return null;
    number = number * FIFTY_EIGHT + BigInt(index);
  }
  let leadingZeros = 0;
  for (const character of value) {
    if (character !== "1") break;
    leadingZeros += 1;
  }
  const hex = number.toString(16);
  const padded = hex.length % 2 === 0 ? hex : `0${hex}`;
  const body = hex === "0" ? [] : Array.from({ length: padded.length / 2 }, (_, index) =>
    Number.parseInt(padded.slice(index * 2, index * 2 + 2), 16),
  );
  return new Uint8Array([...Array<number>(leadingZeros).fill(0), ...body]);
}

/** A Solana address is exactly 32 bytes of canonical base58. */
export function isValidSolanaAddress(value: unknown): value is string {
  if (typeof value !== "string" || value.length < 32 || value.length > 44) return false;
  return base58Decode(value)?.length === 32;
}

/** Base58 addresses are case-sensitive; compare them exactly. */
export function sameAddress(a: string | null | undefined, b: string | null | undefined): boolean {
  return typeof a === "string" && typeof b === "string" && a === b;
}
