import { address } from "@solana/kit";
import { integer, u64 } from "./amounts.mts";

const MICRODOLLARS = BigInt(1_000_000);
const TRANSACTION_LIMIT = BigInt(1_000) * MICRODOLLARS;
const DAILY_LIMIT = BigInt(5_000) * MICRODOLLARS;
export const MAX_VALUATION_AGE_MS = 60_000;

export interface UsdUpperBound {
  readonly network: "mainnet";
  readonly mint: string;
  readonly observedAt: number;
  readonly expiresAt: number;
  /** Upper bound in microdollars per raw atom, expressed as a rational. */
  readonly microdollarNumerator: string;
  readonly atomDenominator: string;
}

export interface RawAmount {
  readonly mint: string;
  readonly atoms: string;
}

export function valueInMicrodollars(
  amount: RawAmount, independentlyVerified: ReadonlyMap<string, UsdUpperBound>, now: number,
): bigint {
  const atoms = u64(amount.atoms);
  address(amount.mint);
  integer(now, 0);
  if (atoms === BigInt(0)) return atoms;
  const bound = independentlyVerified.get(amount.mint);
  if (!bound || bound.network !== "mainnet" || bound.mint !== amount.mint ||
      integer(bound.observedAt, 0, now) < now - MAX_VALUATION_AGE_MS || integer(bound.expiresAt, 0) <= now) {
    throw new Error("valuation-unavailable");
  }
  const numerator = u64(bound.microdollarNumerator);
  const denominator = u64(bound.atomDenominator);
  if (!numerator || !denominator) throw new Error("valuation-unavailable");
  return (atoms * numerator + denominator - BigInt(1)) / denominator;
}

/** Daily usage is a separately supplied UTC-day aggregate. This function does not reserve funds. */
export function checkFinancialLimits(input: {
  readonly input: RawAmount;
  readonly outputUpperBound: RawAmount;
  readonly fees: readonly RawAmount[];
  readonly independentlyVerified: ReadonlyMap<string, UsdUpperBound>;
  readonly dailyUsage: { readonly utcDay: string; readonly microdollars: string };
  readonly now: number;
}): string {
  const { independentlyVerified, now } = input;
  if (input.dailyUsage.utcDay !== new Date(integer(now, 0)).toISOString().slice(0, 10)) {
    throw new Error("daily-usage-unavailable");
  }
  const value = (amount: RawAmount) => valueInMicrodollars(amount, independentlyVerified, now);
  const inputValue = value(input.input);
  const outputValue = value(input.outputUpperBound);
  const exposure = input.fees.reduce((total, fee) => total + value(fee), inputValue > outputValue ? inputValue : outputValue);
  if (exposure > TRANSACTION_LIMIT) throw new Error("transaction-limit-exceeded");
  if (exposure + u64(input.dailyUsage.microdollars) > DAILY_LIMIT) throw new Error("daily-limit-exceeded");
  return String(exposure);
}
