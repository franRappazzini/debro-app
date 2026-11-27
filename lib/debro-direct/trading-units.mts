/**
 * Exact decimal <-> protocol-integer conversion for the broker-facing form.
 *
 * The deployed market prices each *lot* in quote atoms and sizes each lot in
 * base atoms. The UI shows dUSDC per dSTOCK and an amount in dSTOCK, so every
 * conversion here uses BigInt and rejects increments the market cannot express
 * instead of rounding the user's order.
 */

export type MarketUnits = {
  readonly baseLotSize: string;
  readonly priceTick: string;
  readonly baseDecimals: number;
  readonly quoteDecimals: number;
};

const decimalPattern = /^(?:0|[1-9][0-9]{0,9})(?:\.[0-9]{0,12})?$/u;

function power10(exponent: number): bigint {
  if (!Number.isInteger(exponent) || exponent < 0 || exponent > 18) throw new Error("invalid-decimals");
  return BigInt(10) ** BigInt(exponent);
}

/** Parse a plain decimal into integer atoms, without floating-point arithmetic. */
export function decimalToAtoms(value: string, decimals: number): bigint | null {
  if (!decimalPattern.test(value) || value.endsWith(".")) return null;
  const [whole, fraction = ""] = value.split(".");
  if (fraction.length > decimals) return null;
  return BigInt(whole) * power10(decimals) + BigInt(fraction.padEnd(decimals, "0") || "0");
}

/** The inverse of decimalToAtoms: always exact, never rounds. */
export function atomsToDecimal(atoms: string | bigint, decimals: number): string {
  let value = typeof atoms === "bigint" ? atoms : BigInt(atoms);
  const negative = value < BigInt(0);
  if (negative) value = -value;
  const scale = power10(decimals);
  const whole = value / scale;
  const fraction = decimals === 0 ? "" : (value % scale).toString().padStart(decimals, "0").replace(/0+$/u, "");
  return `${negative ? "-" : ""}${whole}${fraction ? "." + fraction : ""}`;
}

/** Convert a displayed dUSDC-per-dSTOCK price into exact quote atoms per lot. */
export function pricePerStockToPerLotAtoms(pricePerStock: string, market: MarketUnits): bigint | null {
  const quotePerStock = decimalToAtoms(pricePerStock, market.quoteDecimals);
  if (quotePerStock === null || quotePerStock <= BigInt(0)) return null;
  const scaled = quotePerStock * BigInt(market.baseLotSize);
  const divisor = power10(market.baseDecimals);
  if (scaled % divisor !== BigInt(0)) return null;
  return scaled / divisor;
}

/** Convert an exact on-chain price-per-lot into the displayed dUSDC per dSTOCK. */
export function pricePerLotAtomsToPerStock(pricePerLotAtoms: string | bigint, market: MarketUnits): string | null {
  const scaled = BigInt(pricePerLotAtoms) * power10(market.baseDecimals);
  const divisor = BigInt(market.baseLotSize);
  if (scaled <= BigInt(0) || scaled % divisor !== BigInt(0)) return null;
  return atomsToDecimal(scaled / divisor, market.quoteDecimals);
}

/** Convert a displayed dSTOCK amount into whole protocol lots. */
export function stockAmountToLots(amount: string, market: MarketUnits): bigint | null {
  const baseAtoms = decimalToAtoms(amount, market.baseDecimals);
  if (baseAtoms === null || baseAtoms <= BigInt(0)) return null;
  const lot = BigInt(market.baseLotSize);
  if (baseAtoms % lot !== BigInt(0)) return null;
  return baseAtoms / lot;
}

/** Convert an exact on-chain base-atom amount into the displayed dSTOCK amount. */
export function baseAtomsToStock(atoms: string | bigint, market: MarketUnits): string {
  return atomsToDecimal(atoms, market.baseDecimals);
}

/** Exact dUSDC total for a price per lot and a number of lots. */
export function totalFromAtoms(pricePerLotAtoms: bigint, lots: bigint, market: MarketUnits): string {
  return atomsToDecimal(pricePerLotAtoms * lots, market.quoteDecimals);
}

export function lotSizeDisplay(market: MarketUnits): string {
  return atomsToDecimal(market.baseLotSize, market.baseDecimals);
}

export function tickDisplay(market: MarketUnits, asStockFraction: boolean): string {
  const tick = BigInt(market.priceTick);
  if (!asStockFraction) return atomsToDecimal(tick, market.quoteDecimals);
  const scaled = tick * power10(market.baseDecimals);
  const divisor = BigInt(market.baseLotSize);
  return scaled % divisor === BigInt(0)
    ? atomsToDecimal(scaled / divisor, market.quoteDecimals) : atomsToDecimal(tick, market.quoteDecimals);
}
