import type { WalletPnlSnapshot, WalletPnlToken } from "./coingecko-pnl.mts";
import type { Position } from "./holdings.mts";

/**
 * Presentation of CoinGecko wallet P&L for exact verified xStock positions.
 * This is a reconciliation of provider evidence, not a cost-basis engine: it
 * never derives a new basis and withholds a metric when the provider's trade
 * balance, averages or coverage cannot be trusted.
 */
export type TokenPerformance = {
  mint: string;
  averageBuyPriceUsd: string | null;
  unrealizedPnlUsd: string | null;
  realizedPnlUsd: string | null;
  reason: "transferred" | "cost-basis" | "missing" | "inconsistent" | null;
};

export type PerformanceSummary = {
  realizedPnlUsd: string | null;
  unrealizedPnlUsd: string | null;
  /** At least one xStock metric was withheld or unavailable. */
  partial: boolean;
};

export type WalletPerformance = {
  tokens: ReadonlyMap<string, TokenPerformance>;
  summary: PerformanceSummary;
  retrievedAt: number;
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

type TokenOutcome = { realized: string | null; averageBuy: string | null; unrealized: string | null; reason: TokenPerformance["reason"] };

function evaluate(token: WalletPnlToken, position: Position | undefined, now: number): TokenOutcome {
  const unavailable = (reason: TokenPerformance["reason"]): TokenOutcome => ({ realized: null, averageBuy: null, unrealized: null, reason });
  try {
    const buyAmount = parseDec(token.totalBuyTokenAmount), sellAmount = parseDec(token.totalSellTokenAmount);
    const buyUsd = parseDec(token.totalBuyUsd), sellUsd = parseDec(token.totalSellUsd);
    // Counts and amounts must describe the same trades before any figure is used.
    if (token.totalBuyCount === 0 ? buyAmount.n !== BigInt(0) || buyUsd.n !== BigInt(0) : buyAmount.n <= BigInt(0) || buyUsd.n <= BigInt(0)) return unavailable("inconsistent");
    if (token.totalSellCount === 0 ? sellAmount.n !== BigInt(0) || sellUsd.n !== BigInt(0) : sellAmount.n <= BigInt(0) || sellUsd.n <= BigInt(0)) return unavailable("inconsistent");
    if (token.totalBuyCount > 0 && (token.averageBuyPriceUsd === null || !consistentAverage(token.totalBuyUsd, token.totalBuyTokenAmount, token.averageBuyPriceUsd))) return unavailable("inconsistent");
    if (token.totalSellCount > 0 && (token.averageSellPriceUsd === null || !consistentAverage(token.totalSellUsd, token.totalSellTokenAmount, token.averageSellPriceUsd))) return unavailable("inconsistent");
    if (token.unrealizedPnlUsd !== null && finite(token.unrealizedPnlUsd) === null) return unavailable("inconsistent");
    const net = subDec(buyAmount, sellAmount);
    if (position && token.decimals !== position.decimals) return unavailable("inconsistent");
    if (position) {
      // The provider's calculated trade balance must equal the exact on-chain
      // base holding; a transfer in or out makes its basis unattributable.
      if (!sameQuantity(net, parseDec(position.baseAmount))) return unavailable("transferred");
      // A converted average is only as current as the multiplier evidence.
      // Expired mint evidence or a due scheduled change withholds the price
      // conversion, while the independent provider USD P&L remains valid.
      const multiplierCurrent = !(position.scaled || position.multiplier !== 1) ||
        !((position.quantityValidUntil !== undefined && now >= position.quantityValidUntil) ||
          (position.multiplierChangeAt !== undefined && now >= position.multiplierChangeAt));
      const unrealized = token.unrealizedPnlUsd;
      return {
        realized: token.realizedPnlUsd,
        // The all-history average is the remaining holding's basis only when
        // nothing was sold; otherwise it describes past buys, not this position.
        averageBuy: multiplierCurrent && token.totalSellCount === 0 ? normalizedAverage(token.averageBuyPriceUsd, position.multiplier) : null,
        // USD P&L is unit-invariant: the base quantity was reconciled above and
        // the verified multiplier changes display units, not the dollar amount.
        unrealized,
        reason: unrealized === null ? "cost-basis" : null,
      };
    }
    // A closed position must have no trade balance left. A negative balance
    // means tokens were transferred out, so realized basis is suspect.
    if (!sameQuantity(net, parseDec("0"))) return unavailable("transferred");
    if (token.totalBuyCount === 0 && token.totalSellCount > 0) return unavailable("cost-basis");
    return { realized: token.realizedPnlUsd, averageBuy: null, unrealized: null, reason: null };
  } catch {
    return unavailable("inconsistent");
  }
}

export function walletPerformance(
  snapshot: Pick<WalletPnlSnapshot, "retrievedAt" | "tokens"> | undefined,
  positions: readonly Position[],
  isXStock: (mint: string) => boolean = () => true,
  coverageComplete = true,
  positionsKnown = true,
  now = Date.now(),
): WalletPerformance | null {
  if (!snapshot) return null;
  const byMint = new Map<string, Position>();
  for (const position of positions) if (position.asset.mint) byMint.set(position.asset.mint, position);
  const tokens = new Map<string, TokenPerformance>();
  let realized: Dec = { n: BigInt(0), scale: 0 };
  let unrealized: Dec = { n: BigInt(0), scale: 0 };
  let realizedComplete = true, unrealizedComplete = true;
  const seen = new Set<string>();
  for (const token of snapshot.tokens) {
    if (!isXStock(token.mint)) continue;
    seen.add(token.mint);
    const position = byMint.get(token.mint);
    const outcome = evaluate(token, position, now);
    const tokenPerformance: TokenPerformance = {
      mint: token.mint,
      averageBuyPriceUsd: outcome.averageBuy,
      unrealizedPnlUsd: outcome.unrealized,
      realizedPnlUsd: outcome.realized,
      reason: outcome.reason,
    };
    tokens.set(token.mint, tokenPerformance);
    if (outcome.realized === null) realizedComplete = false;
    else realized = addDec(realized, parseDec(outcome.realized));
    if (position) {
      if (outcome.unrealized === null) unrealizedComplete = false;
      else unrealized = addDec(unrealized, parseDec(outcome.unrealized));
    }
  }
  for (const position of byMint.values()) {
    if (!position.asset.mint || seen.has(position.asset.mint)) continue;
    // No provider row means no observed trades for this mint. Neither the
    // realized nor unrealized population can be called complete without one.
    tokens.set(position.asset.mint, { mint: position.asset.mint, averageBuyPriceUsd: null,
      unrealizedPnlUsd: null, realizedPnlUsd: null, reason: "missing" });
    realizedComplete = false;
    unrealizedComplete = false;
  }
  if (tokens.size === 0 && positions.length === 0) return null;
  if (!coverageComplete || !positionsKnown) { realizedComplete = false; unrealizedComplete = false; }
  return {
    tokens,
    retrievedAt: snapshot.retrievedAt,
    summary: {
      realizedPnlUsd: realizedComplete ? decToString(realized) : null,
      unrealizedPnlUsd: unrealizedComplete ? decToString(unrealized) : null,
      partial: !realizedComplete || !unrealizedComplete,
    },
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
  isXStock?: (mint: string) => boolean;
  now?: number;
  freshMs?: number;
  /** Client receipt time; avoids server/client clock skew for age. */
  receivedAt?: number;
}) {
  const now = input.now ?? Date.now();
  const view = walletPerformance(input.data, input.positions, input.isXStock, input.data?.complete ?? true, input.positionsKnown, now);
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
