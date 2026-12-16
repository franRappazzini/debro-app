/** Protocol atoms and block heights are canonical unsigned integers, never display quantities. */
export function u64(value: unknown): bigint {
  if (typeof value !== "string" || !/^(0|[1-9][0-9]{0,19})$/u.test(value)) throw new Error("invalid-amount");
  const amount = BigInt(value);
  if (amount > BigInt("18446744073709551615")) throw new Error("invalid-amount");
  return amount;
}

export function integer(value: unknown, min: number, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error("invalid-integer");
  }
  return value;
}
