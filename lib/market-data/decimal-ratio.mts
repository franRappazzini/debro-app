/** Parse a positive provider decimal without rounding through binary floating point. */
export function decimalRatio(value: string) {
  const match = /^(0|[1-9]\d*)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/u.exec(value);
  if (!match || value.length > 512 || !Number.isFinite(Number(value)) || Number(value) <= 0) return null;
  const [, integer, fraction = "", exponent = "0"] = match;
  const places = fraction.length - Number(exponent);
  if (!Number.isSafeInteger(places) || Math.abs(places) > 1_024) return null;
  const atom = BigInt(integer + fraction);
  return {
    numerator: places < 0 ? atom * BigInt(10) ** BigInt(-places) : atom,
    denominator: places > 0 ? BigInt(10) ** BigInt(places) : BigInt(1),
  };
}
