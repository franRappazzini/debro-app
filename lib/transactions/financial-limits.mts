import { address } from "@solana/kit";
import { walletNetworks } from "../portfolio/networks.mts";
import { mintQuantityRatio, type MintAmountEvidence } from "../xstocks/mint-amounts.mts";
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

/** Normalized only by a reviewed server-side source adapter. Display prices carry no such contract. */
type IndependentObservation = {
  readonly source: string;
  readonly network: "mainnet";
  readonly mint: string;
  readonly units: "scaled-mint-unit";
  readonly observedAt: number;
  readonly lowerMicrodollars: string;
  readonly upperMicrodollars: string;
};

const rateScale = BigInt(1_000_000);
const bps = BigInt(10_000);

export function deriveIndependentUsdBound(input: {
  readonly mint: MintAmountEvidence;
  readonly observations: readonly IndependentObservation[];
  readonly requiredSources: readonly [string, string];
  readonly now: number;
  readonly maximumDeviationBps: number;
  /** Independent USDC/USD must lie inside this Owner-approved interval. */
  readonly usdcPolicy?: { minimumMicrodollars: string; maximumMicrodollars: string };
}): UsdUpperBound {
  const { mint, observations, requiredSources, now } = input;
  const deviation = BigInt(integer(input.maximumDeviationBps, 0, 9_999));
  const time = integer(now, 0);
  const isUsdc = mint.mint === walletNetworks.mainnet.usdcMint;
  if (mint.cluster !== "mainnet" || requiredSources[0] === requiredSources[1] || observations.length !== 2 ||
      requiredSources.some(source => !source || /jupiter|display/iu.test(source)) ||
      (isUsdc && (mint.scaled || !input.usdcPolicy || mint.decimals !== walletNetworks.mainnet.usdcDecimals ||
        mint.tokenProgram !== walletNetworks.mainnet.usdcProgram))) throw new Error("valuation-unavailable");
  const intervals = requiredSources.map(source => {
    const price = observations.find(row => row.source === source);
    if (!price || price.network !== mint.cluster || price.mint !== mint.mint || price.units !== "scaled-mint-unit" ||
        !Number.isSafeInteger(price.observedAt) || price.observedAt > time || price.observedAt < 0 ||
        price.observedAt <= time - MAX_VALUATION_AGE_MS) throw new Error("valuation-unavailable");
    const lower = u64(price.lowerMicrodollars);
    const upper = u64(price.upperMicrodollars);
    if (!lower || upper < lower || upper * bps > lower * (bps + deviation)) throw new Error("valuation-unavailable");
    return { lower, upper, observedAt: price.observedAt };
  });
  const lower = intervals[0].lower < intervals[1].lower ? intervals[0].lower : intervals[1].lower;
  const upper = intervals[0].upper > intervals[1].upper ? intervals[0].upper : intervals[1].upper;
  if (upper * bps > lower * (bps + deviation) ||
      (isUsdc && (lower < u64(input.usdcPolicy!.minimumMicrodollars) || upper > u64(input.usdcPolicy!.maximumMicrodollars)))) {
    throw new Error("valuation-discrepancy");
  }
  const { numerator, denominator } = mintQuantityRatio("1", mint, time);
  const upperRate = (upper * numerator * rateScale + denominator - BigInt(1)) / denominator;
  const observedAt = Math.min(...intervals.map(interval => interval.observedAt));
  return { network: "mainnet", mint: address(mint.mint), observedAt, expiresAt: Math.min(mint.validUntil, observedAt + MAX_VALUATION_AGE_MS),
    microdollarNumerator: String(u64(String(upperRate))), atomDenominator: String(rateScale) };
}
