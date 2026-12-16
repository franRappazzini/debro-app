import { decimalRatio } from "../market-data/decimal-ratio.mts";
import { u64 } from "./amounts.mts";

type LegacyCostReference = { solUsd: number; usdcUsd: number };
type PriceReference = { usdPrice: string; observedAt: number; validUntil: number };
export type JupiterCostReference = {
  provider: "jupiter-price-v3";
  sol: PriceReference | null;
  usdc: PriceReference | null;
};
export type SettledCostReference = LegacyCostReference | JupiterCostReference;

const solAmount = /^(?:0|[1-9]\d*)(?:\.\d{1,9})?$/u;
const solAtoms = BigInt(1_000_000_000);
const displayScale = BigInt(1_000_000);

/** Indicative conversion only; settlement remains denominated in exact SOL. */
export function settledCostUsdc(sol: string, prices: LegacyCostReference | undefined): number | null {
  if (!solAmount.test(sol)) return null;
  if (Number(sol) === 0) return 0;
  if (!prices || !Number.isFinite(prices.solUsd) || prices.solUsd <= 0 || !Number.isFinite(prices.usdcUsd) || prices.usdcUsd <= 0) return null;
  const result = Number(sol) * prices.solUsd / prices.usdcUsd;
  return Number.isFinite(result) && result > 0 ? result : null;
}

function currentPrice(reference: PriceReference | null, now: number) {
  if (!reference || !Number.isSafeInteger(now) || !Number.isSafeInteger(reference.observedAt) ||
      !Number.isSafeInteger(reference.validUntil) || reference.observedAt < 0 ||
      reference.observedAt > now || now >= reference.validUntil) return null;
  return decimalRatio(reference.usdPrice);
}

function displayAmount(numerator: bigint, denominator: bigint) {
  const scaled = numerator * displayScale;
  const belowMinimum = scaled > BigInt(0) && scaled < denominator;
  const rounded = belowMinimum ? BigInt(1) : (scaled + denominator / BigInt(2)) / denominator;
  const digits = rounded.toString().padStart(7, "0");
  return { amount: `${digits.slice(0, -6)}.${digits.slice(-6)}`, belowMinimum };
}

/** Apply market references to a copy of the exact SOL fee for presentation only. */
export function settledJupiterCost(sol: string, reference: JupiterCostReference, now: number) {
  const unavailable = { usd: null, usdc: null };
  if (sol.length > 21 || !solAmount.test(sol)) return unavailable;
  const [whole, fraction = ""] = sol.split(".");
  let atoms: bigint;
  try {
    atoms = u64((whole + fraction.padEnd(9, "0")).replace(/^0+(?=\d)/u, ""));
  } catch {
    return unavailable;
  }
  const solPrice = currentPrice(reference.sol, now);
  if (!solPrice) return unavailable;
  const numerator = atoms * solPrice.numerator;
  const denominator = solAtoms * solPrice.denominator;
  const usdcPrice = currentPrice(reference.usdc, now);
  return {
    usd: displayAmount(numerator, denominator),
    usdc: usdcPrice ? displayAmount(numerator * usdcPrice.denominator, denominator * usdcPrice.numerator) : null,
  };
}
