import { fundsFresh, portfolioDisplayFreshness } from "./funds-view.mts";
import type { Portfolio, Position } from "./holdings.mts";
export function portfolioState(data: Portfolio | undefined, failed: boolean, now: number) {
  if (!data) return failed ? "unavailable" : "loading";
  if (data.fundsStatus === "disabled") return !fundsFresh(data.fetchedAt, now, failed) ? "unavailable" : "disabled";
  if (data.positionsStatus === "stale") return "stale";
  if (data.cluster === "mainnet" && data.positionsStatus !== "fresh") return "unavailable";
  const observedAt = data.cluster === "mainnet" ? data.indexedAt ?? null : undefined;
  if (portfolioDisplayFreshness(data.positionsFetchedAt ?? data.fetchedAt, observedAt, now, failed) === "stale") return "stale";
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
    ...(keepFunds && { fundsStatus: "stale", walletBalances: previous.walletBalances,
      solLamports: previous.solLamports, usdcTotalAtoms: previous.usdcTotalAtoms, usdcAvailableAtoms: previous.usdcAvailableAtoms,
      fundsFetchedAt: previous.fundsFetchedAt ?? previous.fetchedAt,
      fundsIndexedAt: previous.fundsIndexedAt === undefined ? previous.indexedAt : previous.fundsIndexedAt }),
    ...(keepPositions && { indexedAt: previous.indexedAt }),
  };
}
