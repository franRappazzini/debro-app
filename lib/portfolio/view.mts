import type { Portfolio, Position } from "./holdings.mts";
export type MainnetPositionPrice = {
  source: "jupiter-swap-v2";
  denomination: "USD";
  basis: "unscaled-token";
  usdPerBaseToken: number;
  observedAt: number;
  freshUntil: number;
  expiresAt: number;
};

export function mainnetPositionValue(position: Position, price: MainnetPositionPrice | undefined, now: number) {
  const { multiplier, scaled, quantityValidUntil } = position;
  if (!price || now >= price.expiresAt || !Number.isFinite(price.usdPerBaseToken) ||
      price.usdPerBaseToken <= 0 || BigInt(position.rawAmount) > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  const value = Number(position.baseAmount) * price.usdPerBaseToken;
  const divisor = scaled ? multiplier : 1;
  const unit = price.usdPerBaseToken / divisor;
  return Number.isFinite(value) && Number.isFinite(unit) && unit > 0 ? {
    value, priceUsd: unit, stale: now >= price.freshUntil || quantityValidUntil !== undefined && now >= quantityValidUntil,
  } : null;
}

export const portfolioFreshMs = 60_000;
export function portfolioState(data: Portfolio | undefined, failed: boolean, now: number) {
  if (!data) return failed ? "unavailable" : "loading";
  if (data.fundsStatus === "disabled") return failed || now - data.fetchedAt >= portfolioFreshMs ? "unavailable" : "disabled";
  if (data.positionsStatus === "stale") return "stale";
  if (data.cluster === "mainnet" && data.positionsStatus !== "fresh") return "unavailable";
  if (failed || now - data.fetchedAt >= portfolioFreshMs ||
      (data.cluster === "mainnet" && data.investmentBalances && now >= data.investmentBalances.buy.validUntil)) return "stale";
  if (data.positionsStatus === "unavailable" || data.fundsStatus === "unavailable") return "unavailable";
  if (!data.walletCount) return "noWallet";
  return data.positions.length ? "holdings" : "empty";
}
export function estimatedValue(position: Position, price: number | null | undefined) {
  // Issuer USD quotes identify the token, but do not assert a Scaled UI quote
  // unit. Only ordinary, unscaled token units are known to be compatible.
  if (position.scaled || price == null || !Number.isFinite(price) || price < 0 || BigInt(position.rawAmount) > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  const value = Number(position.baseAmount) * price;
  return Number.isFinite(value) ? value : null;
}
export function estimatedTotal(values: readonly (number | null)[]) {
  if (!values.length || values.some(value => value === null)) return null;
  const total = values.reduce<number>((sum, value) => sum + value!, 0);
  return Number.isFinite(total) ? total : null;
}
export function exactQuantity(value: string) {
  const [whole, fraction] = value.split(".");
  return new Intl.NumberFormat("en", { maximumFractionDigits: 0 }).format(BigInt(whole)) + (fraction ? `.${fraction}` : "");
}

/** A partial refresh can reuse evidence only for the exact verified wallet set on the same network. */
export function retainPortfolioEvidence(previous: Portfolio | undefined, next: Portfolio): Portfolio {
  if (next.fundsStatus === "disabled" || !previous?.associatedWallets?.length ||
      previous.cluster !== next.cluster || previous.associatedWallets.length !== next.associatedWallets?.length ||
      !previous.associatedWallets.every(wallet => next.associatedWallets!.includes(wallet))) return next;

  const keepPositions = next.positionsStatus === "unavailable" &&
    (previous.positionsStatus === "fresh" || previous.positionsStatus === "stale");
  const keepFunds = next.fundsStatus === "unavailable" &&
    (previous.fundsStatus === "fresh" || previous.fundsStatus === "stale");
  if (!keepPositions && !keepFunds) return next;
  return {
    ...next,
    ...(keepPositions && { positions: previous.positions, positionsStatus: "stale",
      positionsFetchedAt: previous.positionsFetchedAt ?? previous.fetchedAt }),
    ...(keepFunds && { fundsStatus: "stale", walletBalances: previous.walletBalances }),
  };
}
