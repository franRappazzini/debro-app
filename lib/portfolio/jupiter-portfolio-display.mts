import type { JupiterPortfolioValue, Position } from "./holdings.mts";

export function jupiterPositionValue(values: Readonly<Record<string, JupiterPortfolioValue>>, position: Position, now: number) {
  const value = position.asset.mint ? values[position.asset.mint] : undefined;
  // A finalized overlay can change the balance before it obtains another valuation.
  return now > 0 && value?.atoms === position.rawAmount && value.multiplier === position.multiplier && now < value.validUntil &&
    Number.isFinite(Number(value.valueUsd)) && Number(value.valueUsd) > 0 ? value : null;
}

/** Sum the exact decimal strings before converting to the existing UI's display number. */
export function totalJupiterPositionValues(values: readonly (JupiterPortfolioValue | null)[]) {
  if (!values.length) return null;
  let total = BigInt(0);
  let digits = 0;
  for (const value of values) {
    if (!value) return null;
    const [whole, cents = ""] = value.valueUsd.split(".");
    const scale = Math.max(digits, cents.length);
    total = total * BigInt(10) ** BigInt(scale - digits) + BigInt(whole + cents.padEnd(scale, "0"));
    digits = scale;
  }
  const display = Number(`${total}e-${digits}`);
  return Number.isFinite(display) ? display : null;
}
