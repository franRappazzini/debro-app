import type { WalletPnlSnapshot, WalletPnlToken } from "./coingecko-pnl.mts";
import type { Position } from "./holdings.mts";

/**
 * Presentation of CoinGecko wallet P&L for exact verified xStock positions.
 * This is a reconciliation of provider evidence, not a cost-basis engine: it
 * never derives a new basis and withholds a metric when the provider's trade
 * balance, averages or coverage cannot be trusted.
 */
export type PerformanceReason =
  | "missing"
  | "quantity-mismatch"
  | "unit-mismatch"
  | "cost-basis"
  | "inconsistent"
  | "multiplier-stale"
  | "after-sell"
  | "holdings-unknown";

/** Each metric carries its own reason so one bad field does not hide the rest. */
export type TokenPerformance = {
  mint: string;
  averageBuyPriceUsd: string | null;
  averageBuyReason: PerformanceReason | null;
  unrealizedPnlUsd: string | null;
  unrealizedReason: PerformanceReason | null;
  realizedPnlUsd: string | null;
  realizedReason: PerformanceReason | null;
};

/**
 * One summary metric. `expected` is null when the population cannot be
 * demonstrated (closed history is not enumerable); it is never inferred from
 * the rows that happen to be present.
 */
export type PerformanceMetricSummary = {
  value: string | null;
  known: number;
  expected: number | null;
  complete: boolean;
};

export type PerformanceSummary = {
  realized: PerformanceMetricSummary;
  unrealized: PerformanceMetricSummary;
};

export type WalletPerformance = {
  tokens: ReadonlyMap<string, TokenPerformance>;
  summary: PerformanceSummary;
  retrievedAt: number;
  /** Current holdings are the last known snapshot, not a fresh observation. */
  holdingsStale: boolean;
};

type Dec = { n: bigint; scale: number };
const decimalPattern = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/u;

function parseDec(value: string): Dec {
  if (value.length > 80 || !decimalPattern.test(value)) throw new Error("invalid-decimal");
  const negative = value.startsWith("-");
  const [whole, fraction = ""] = (negative ? value.slice(1) : value).split(".");
  const n = BigInt(whole + fraction) * (negative ? -BigInt(1) : BigInt(1));
  return normalize({ n, scale: fraction.length });
}
function normalize(value: Dec): Dec {
  let { n, scale } = value;
  while (scale > 0 && n % BigInt(10) === BigInt(0)) { n /= BigInt(10); scale--; }
  return { n, scale };
}
function aligned(a: Dec, b: Dec) {
  const scale = Math.max(a.scale, b.scale);
  return [a.n * BigInt(10) ** BigInt(scale - a.scale), b.n * BigInt(10) ** BigInt(scale - b.scale)] as const;
}
function addDec(a: Dec, b: Dec): Dec {
  const [x, y] = aligned(a, b);
  return normalize({ n: x + y, scale: Math.max(a.scale, b.scale) });
}
function subDec(a: Dec, b: Dec): Dec {
  const [x, y] = aligned(a, b);
  return normalize({ n: x - y, scale: Math.max(a.scale, b.scale) });
}
/** Bounded decimal division for a display-unit conversion; 18 places is far below cent precision. */
function divideDec(a: Dec, b: Dec, scale = 18): Dec {
  if (b.n === BigInt(0)) throw new Error("division-by-zero");
  const numerator = a.n * BigInt(10) ** BigInt(b.scale + scale);
  const denominator = b.n * BigInt(10) ** BigInt(a.scale);
  let quotient = numerator / denominator;
  const remainder = numerator % denominator;
  const twice = (remainder < BigInt(0) ? -remainder : remainder) * BigInt(2);
  const divisor = denominator < BigInt(0) ? -denominator : denominator;
  if (twice >= divisor) quotient += (numerator < BigInt(0)) === (denominator < BigInt(0)) ? BigInt(1) : -BigInt(1);
  return normalize({ n: quotient, scale });
}
/** Plain decimal text for a finite JS number, including exponent notation. */
function plainDecimal(value: number): string | null {
  if (!Number.isFinite(value) || value <= 0) return null;
  const text = String(value);
  if (!/[eE]/u.test(text)) return text;
  const [mantissa, exponent] = text.toLowerCase().split("e");
  const power = Number(exponent);
  if (!Number.isInteger(power)) return null;
  const [whole, fraction = ""] = mantissa.split(".");
  const digits = whole + fraction;
  const point = whole.length + power;
  if (point <= 0) return `0.${"0".repeat(-point)}${digits}`;
  if (point >= digits.length) return digits + "0".repeat(point - digits.length);
  return `${digits.slice(0, point)}.${digits.slice(point)}`;
}
/**
 * Provider quantities and average prices are per base token unit. DeBro shows
 * Scaled UI Amount units, where `uiAmount = baseAmount * multiplier`, so the
 * price per displayed unit is `average_base / multiplier` (value is conserved:
 * `average_base * baseAmount = average_ui * uiAmount`). USD P&L is already a
 * dollar amount and is never rescaled.
 */
function normalizedAverage(average: string | null, multiplier: number) {
  if (average === null) return null;
  const unit = plainDecimal(multiplier);
  if (unit === null) return null;
  try { return decToString(divideDec(parseDec(average), parseDec(unit))); } catch { return null; }
}
function decToString(value: Dec) {
  const negative = value.n < BigInt(0);
  let digits = (negative ? -value.n : value.n).toString();
  if (value.scale === 0) return `${negative ? "-" : ""}${digits}`;
  digits = digits.padStart(value.scale + 1, "0");
  const fraction = digits.slice(-value.scale).replace(/0+$/u, "");
  return `${negative ? "-" : ""}${digits.slice(0, -value.scale)}${fraction ? `.${fraction}` : ""}`;
}
function finite(value: string) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}
/** Provider quantities are floating-point derived; allow representation noise only. */
function sameQuantity(a: Dec, b: Dec) {
  const x = finite(decToString(a)), y = finite(decToString(b));
  if (x === null || y === null) return false;
  return Math.abs(x - y) <= Math.max(1e-12, Math.abs(x) * 1e-9, Math.abs(y) * 1e-9);
}
function consistentAverage(totalUsd: string, totalAmount: string, average: string) {
  const usd = finite(totalUsd), amount = finite(totalAmount), reported = finite(average);
  if (usd === null || amount === null || reported === null || usd < 0 || amount < 0 || reported < 0) return false;
  if (amount === 0) return usd === 0 && reported === 0;
  const ratio = usd / amount;
  return Number.isFinite(ratio) && Math.abs(ratio - reported) <= Math.max(1e-9, Math.abs(ratio) * 1e-6);
}
function isZero(value: string) {
  try { return parseDec(value).n === BigInt(0); } catch { return false; }
}
function sign(value: string): -1 | 0 | 1 {
  const n = finite(value);
  return n === null || n === 0 ? 0 : n < 0 ? -1 : 1;
}

type MetricOutcome = { value: string | null; reason: PerformanceReason | null };
type TokenOutcome = { realized: MetricOutcome; averageBuy: MetricOutcome; unrealized: MetricOutcome };

const unavailable = (reason: PerformanceReason): MetricOutcome => ({ value: null, reason });

function evaluate(token: WalletPnlToken, position: Position | undefined, positionsKnown: boolean, now: number): TokenOutcome {
  try {
    const buyAmount = parseDec(token.totalBuyTokenAmount), sellAmount = parseDec(token.totalSellTokenAmount);
    const buyUsd = parseDec(token.totalBuyUsd), sellUsd = parseDec(token.totalSellUsd);
    // Counts and amounts must describe the same trades before any figure is used.
    const buyCoherent = token.totalBuyCount === 0
      ? buyAmount.n === BigInt(0) && buyUsd.n === BigInt(0)
      : buyAmount.n > BigInt(0) && buyUsd.n > BigInt(0);
    const sellCoherent = token.totalSellCount === 0
      ? sellAmount.n === BigInt(0) && sellUsd.n === BigInt(0)
      : sellAmount.n > BigInt(0) && sellUsd.n > BigInt(0);
    const averageBuyConsistent = token.totalBuyCount === 0 ||
      (token.averageBuyPriceUsd !== null && consistentAverage(token.totalBuyUsd, token.totalBuyTokenAmount, token.averageBuyPriceUsd));
    // Average sell is never displayed or used to validate a displayed metric,
    // so a missing or rounded sell average must not hide the buy side.
    const identity = position === undefined || token.decimals === position.decimals;
    const net = subDec(buyAmount, sellAmount);
    const quantityMatches = position !== undefined
      ? sameQuantity(net, parseDec(position.baseAmount))
      : positionsKnown ? sameQuantity(net, parseDec("0")) : null;
    // A mismatch that exactly matches the scaled display amount indicates an
    // unresolved provider unit, not proof of a transfer. Keep withholding the
    // basis but report the more accurate reason.
    const quantityReason: PerformanceReason = position !== undefined && quantityMatches === false &&
      sameQuantity(net, parseDec(position.uiAmount)) ? "unit-mismatch" : "quantity-mismatch";
    // A converted average is only as current as the multiplier evidence.
    // Expired mint evidence or a due scheduled change withholds the price
    // conversion, while the independent provider USD P&L remains valid.
    const multiplierCurrent = !position || !(position.scaled || position.multiplier !== 1) ||
      !((position.quantityValidUntil !== undefined && now >= position.quantityValidUntil) ||
        (position.multiplierChangeAt !== undefined && now >= position.multiplierChangeAt));

    let averageBuy: MetricOutcome;
    if (!identity || !buyCoherent || !averageBuyConsistent) averageBuy = unavailable("inconsistent");
    else if (token.totalBuyCount === 0) averageBuy = unavailable("cost-basis");
    else if (!position) averageBuy = { value: null, reason: null };
    else if (!quantityMatches) averageBuy = unavailable(quantityReason);
    else if (token.totalSellCount > 0) averageBuy = unavailable("after-sell");
    else if (!multiplierCurrent) averageBuy = unavailable("multiplier-stale");
    else {
      const value = normalizedAverage(token.averageBuyPriceUsd, position.multiplier);
      averageBuy = value === null ? unavailable("inconsistent") : { value, reason: null };
    }

    let unrealized: MetricOutcome;
    if (!position) unrealized = positionsKnown ? { value: null, reason: null } : unavailable("holdings-unknown");
    else if (!identity || !buyCoherent || !sellCoherent) unrealized = unavailable("inconsistent");
    else if (!quantityMatches) unrealized = unavailable(quantityReason);
    else if (!averageBuyConsistent) unrealized = unavailable("inconsistent");
    else if (token.unrealizedPnlUsd === null) unrealized = unavailable("cost-basis");
    else { parseDec(token.unrealizedPnlUsd); unrealized = { value: token.unrealizedPnlUsd, reason: null }; }

    let realized: MetricOutcome;
    if (!identity || !buyCoherent || !sellCoherent) realized = unavailable("inconsistent");
    else if (quantityMatches === false) realized = unavailable(quantityReason);
    else if (quantityMatches === null && !sameQuantity(net, parseDec("0"))) realized = unavailable("holdings-unknown");
    else if (token.totalBuyCount === 0 && token.totalSellCount > 0) realized = unavailable("cost-basis");
    else if (!averageBuyConsistent) realized = unavailable("cost-basis");
    else { parseDec(token.realizedPnlUsd); realized = { value: token.realizedPnlUsd, reason: null }; }

    return { realized, averageBuy, unrealized };
  } catch {
    return { realized: unavailable("inconsistent"), averageBuy: unavailable("inconsistent"), unrealized: unavailable("inconsistent") };
  }
}

function missing(mint: string): TokenPerformance {
  return { mint, averageBuyPriceUsd: null, averageBuyReason: "missing",
    unrealizedPnlUsd: null, unrealizedReason: "missing", realizedPnlUsd: null, realizedReason: "missing" };
}

export function walletPerformance(
  snapshot: Pick<WalletPnlSnapshot, "retrievedAt" | "tokens"> | undefined,
  positions: readonly Position[],
  isXStock: (mint: string) => boolean = () => true,
  coverageComplete = true,
  positionsKnown = true,
  now = Date.now(),
  positionsStale = false,
): WalletPerformance | null {
  if (!snapshot) return null;
  const byMint = new Map<string, Position>();
  for (const position of positions) {
    const mint = position.asset.mint;
    if (mint && isXStock(mint)) byMint.set(mint, position);
  }
  const tokens = new Map<string, TokenPerformance>();
  let realized: Dec = { n: BigInt(0), scale: 0 };
  let unrealized: Dec = { n: BigInt(0), scale: 0 };
  let realizedKnown = 0, unrealizedKnown = 0;
  const seen = new Set<string>();
  for (const token of snapshot.tokens) {
    if (!isXStock(token.mint)) continue;
    seen.add(token.mint);
    const position = byMint.get(token.mint);
    const outcome = evaluate(token, position, positionsKnown, now);
    tokens.set(token.mint, {
      mint: token.mint,
      averageBuyPriceUsd: outcome.averageBuy.value,
      averageBuyReason: outcome.averageBuy.reason,
      unrealizedPnlUsd: outcome.unrealized.value,
      unrealizedReason: outcome.unrealized.reason,
      realizedPnlUsd: outcome.realized.value,
      realizedReason: outcome.realized.reason,
    });
    if (outcome.realized.value !== null) { realized = addDec(realized, parseDec(outcome.realized.value)); realizedKnown++; }
    if (position && outcome.unrealized.value !== null) { unrealized = addDec(unrealized, parseDec(outcome.unrealized.value)); unrealizedKnown++; }
  }
  for (const position of byMint.values()) {
    if (!position.asset.mint || seen.has(position.asset.mint)) continue;
    // No provider row means no observed trades for this mint. Neither the
    // realized nor unrealized population can be called complete without one.
    tokens.set(position.asset.mint, missing(position.asset.mint));
  }
  if (tokens.size === 0 && byMint.size === 0) return null;

  // Unrealized has a demonstrable denominator: current verified open xStock
  // holdings. Realized includes closed history the provider may omit entirely,
  // so its population stays unknown rather than being inferred from returned rows.
  const expectedUnrealized = positionsKnown ? byMint.size : null;
  const unrealizedComplete = expectedUnrealized !== null && unrealizedKnown === expectedUnrealized && coverageComplete && !positionsStale;
  const realizedSummary: PerformanceMetricSummary = {
    value: realizedKnown > 0 ? decToString(realized) : null,
    known: realizedKnown,
    expected: null,
    complete: false,
  };
  const unrealizedSummary: PerformanceMetricSummary = {
    value: unrealizedKnown > 0 ? decToString(unrealized) : unrealizedComplete ? "0" : null,
    known: unrealizedKnown,
    expected: expectedUnrealized,
    complete: unrealizedComplete,
  };
  return {
    tokens,
    retrievedAt: snapshot.retrievedAt,
    holdingsStale: positionsStale,
    summary: { realized: realizedSummary, unrealized: unrealizedSummary },
  };
}

export function performanceTone(value: string | null): "neutral" | "positive" | "negative" {
  const direction = value === null ? 0 : sign(value);
  return direction > 0 ? "positive" : direction < 0 ? "negative" : "neutral";
}

export const walletPnlFreshMs = 5 * 60_000;

/**
 * Last-good presentation. Data is stale after a failed refetch or once it is
 * older than the refresh window; the provider publishes no observation time,
 * so `retrievedAt` is the only defensible age.
 */
export function walletPerformancePresentation(input: {
  data?: (Pick<WalletPnlSnapshot, "retrievedAt" | "tokens"> & { complete?: boolean });
  failed: boolean;
  positions: readonly Position[];
  positionsKnown: boolean;
  positionsStale?: boolean;
  isXStock?: (mint: string) => boolean;
  now?: number;
  freshMs?: number;
  /** Client receipt time; avoids server/client clock skew for age. */
  receivedAt?: number;
}) {
  const now = input.now ?? Date.now();
  const view = walletPerformance(input.data, input.positions, input.isXStock, input.data?.complete ?? true, input.positionsKnown, now, input.positionsStale ?? false);
  const freshMs = input.freshMs ?? walletPnlFreshMs;
  const observedAt = input.receivedAt ?? input.data?.retrievedAt;
  const aged = observedAt === undefined ? false :
    !Number.isSafeInteger(observedAt) || observedAt <= 0 || now - observedAt > freshMs;
  return { view, stale: input.data !== undefined && (input.failed || aged) };
}

/** Exact decimal USD text for display; the caller owns locale formatting. */
export function performanceValue(value: string | null) {
  if (value === null) return null;
  return isZero(value) ? "0" : value;
}
