import { fundsFresh, portfolioDisplayFreshness } from "./funds-view.mts";
import type { Portfolio, Position } from "./holdings.mts";
import type { MarketAsset } from "../market-data/contract.mts";
import { decimalAmount } from "../xstocks/mint-amounts.mts";
export function portfolioState(data: Portfolio | undefined, failed: boolean, now: number) {
  if (!data) return failed ? "unavailable" : "loading";
  if (data.fundsStatus === "disabled") return !fundsFresh(data.fetchedAt, now, failed) ? "unavailable" : "disabled";
  if (data.positionsStatus === "stale") return "stale";
  if (data.cluster === "mainnet" && data.positionsStatus !== "fresh") return "unavailable";
  const observedAt = data.indexedAt;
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

/** Reuse a market observation only for the exact verified instrument identity. */
export function compatibleMarketAsset(position: Position, market: MarketAsset | undefined) {
  if (!market || market.network !== "solana-mainnet" || market.assetId !== position.asset.id ||
      position.asset.verification !== "verified" || !position.asset.mint || market.mint !== position.asset.mint) return undefined;
  return market;
}

export type MarketChange = {
  value: string;
  /** The change describes the market, not the basis of the displayed position price. */
  reference: boolean;
  /** The observation is aggregated RWA data, not this exact mint's market. */
  aggregate: boolean;
  /** The underlying market price observation is stale. */
  stale: boolean;
};

/**
 * 24h market-reference change for presentation. It never values, sizes or
 * sorts a position, and it is null rather than zero when unavailable.
 */
export function positionMarketChange(position: Position, market: MarketAsset | undefined,
  compatible: { price: number; basis?: "market_price" | "onchain" } | null): MarketChange | null {
  const matched = compatibleMarketAsset(position, market);
  const value = matched?.change24hPercent;
  if (value == null || !/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/u.test(value) || !Number.isFinite(Number(value))) return null;
  // Only the individual xStock price path values the position at this exact
  // market observation; provider, on-chain-quote and aggregate figures are
  // separate references.
  const sameBasis = compatible !== null && compatible.basis === "market_price" && matched!.priceScope === "individual_xstock" &&
    matched!.priceFreshness === "fresh" && position.multiplier === 1 && position.uiAmount === position.baseAmount;
  return { value, reference: !sameBasis, aggregate: matched!.priceScope === "aggregated_rwa", stale: matched!.priceFreshness === "stale" };
}

/** Validate the on-chain quote's supply unit and FDV relationship before using it for RPC quantities. */
export type MarketValuation = {
  price: number;
  value: number;
  /** The observation is past its freshness TTL but still inside display retention. */
  stale: boolean;
  /** Retrieval time of the dataset that actually produced this valuation. */
  observedAt: number | null;
  basis: "market_price" | "onchain";
};
/**
 * Indicative display valuation. A compatible observation that merely aged is
 * kept and marked stale instead of being blanked; it never becomes fresh, and
 * every identity, unit, multiplier and supply/FDV check still applies. Fresh
 * evidence wins over stale evidence, and the returned timestamp identifies
 * the dataset actually used.
 */
export function compatibleMarketValuation(position: Position, market: MarketAsset | undefined): MarketValuation | null {
  const matched = compatibleMarketAsset(position, market);
  if (!matched || !/^(0|[1-9]\d*)$/u.test(position.rawAmount) ||
      BigInt(position.rawAmount) > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  const number = (value: string) => /^(?:\d+)(?:\.\d+)?(?:e[+-]?\d+)?$/iu.test(value) ? Number(value) : NaN;
  const quantity = number(position.baseAmount), ui = number(position.uiAmount);
  if (!Number.isFinite(quantity) || quantity <= 0 || !Number.isFinite(ui) || ui <= 0) return null;
  const candidates: MarketValuation[] = [];
  if (position.multiplier === 1 && position.uiAmount === position.baseAmount && matched.priceScope === "individual_xstock" &&
      matched.priceFreshness !== "unavailable" && matched.indicativePriceUsd !== null) {
    const price = number(matched.indicativePriceUsd), value = quantity * price;
    if (Number.isFinite(price) && price >= 0 && Number.isFinite(value)) candidates.push({ price, value,
      stale: matched.priceFreshness === "stale", observedAt: matched.priceRetrievedAt ?? null, basis: "market_price" });
  }
  const quote = matched.onchainValuation;
  if (quote && matched.statisticsFreshness !== "unavailable" && Number.isInteger(position.decimals) && position.decimals >= 0 && position.decimals <= 255 &&
      /^(0|[1-9]\d{0,19})(?:\.0+)?$/u.test(quote.rawSupply) && /^\d+(?:\.\d+)?$/u.test(quote.normalizedSupply)) {
    const rawSupply = quote.rawSupply.split(".")[0];
    const canonical = (value: string) => value.replace(/^0+(?=\d)/u, "").replace(/(\.\d*?)0+$/u, "$1").replace(/\.$/u, "");
    const basePrice = number(quote.priceUsd), supply = number(quote.normalizedSupply), fdv = number(quote.fdvUsd);
    const expected = basePrice * supply;
    const value = quantity * basePrice, price = value / ui;
    if (BigInt(rawSupply) !== BigInt(0) && BigInt(rawSupply) <= BigInt("18446744073709551615") &&
        canonical(quote.normalizedSupply) === decimalAmount(BigInt(rawSupply), position.decimals) &&
        canonical(position.baseAmount) === decimalAmount(BigInt(position.rawAmount), position.decimals) &&
        Number.isFinite(expected) && expected > 0 && Number.isFinite(fdv) && fdv > 0 &&
        Math.abs(expected - fdv) <= Math.max(expected, fdv) * 0.000001 &&
        Number.isFinite(value) && Number.isFinite(price)) {
      candidates.push({ price, value, stale: matched.statisticsFreshness === "stale",
        observedAt: matched.statisticsRetrievedAt ?? null, basis: "onchain" });
    }
  }
  // Prefer fresh evidence. Between equally aged observations, prefer the newer.
  candidates.sort((left, right) => Number(left.stale) - Number(right.stale) || (right.observedAt ?? 0) - (left.observedAt ?? 0));
  return candidates[0] ?? null;
}
export function estimatedTotal(values: readonly (number | null)[]) {
  if (!values.length || values.some(value => value === null)) return null;
  const total = values.reduce<number>((sum, value) => sum + value!, 0);
  return Number.isFinite(total) ? total : null;
}
/**
 * "Last known" is surfaced only when a compatible valuation is genuinely aged
 * for display: past normal retention, supplied by the longer-retention
 * fallback, or after a failed market refresh. A one-minute TTL gap is ordinary
 * and stays unlabelled.
 */
export function lastKnownValuation(input: { stale: boolean; ageMs: number | null; retained: boolean; failed: boolean; retentionMs: number }) {
  return input.stale && (input.retained || input.failed || (input.ageMs !== null && input.ageMs > input.retentionMs));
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

  // A request can start before another request (or a settlement update) and
  // finish afterwards. Never replace a newer finalized bank with an older one.
  // Compare the selected wallet as well as the associated set: a set may
  // contain multiple wallets while a Mainnet snapshot covers just one.
  const sameBalances = previous.walletBalances?.length === next.walletBalances?.length &&
    previous.walletBalances?.every(balance => next.walletBalances?.some(item => item.address === balance.address));
  const oldSlots = previous.observationSlots, newSlots = next.observationSlots;
  if (sameBalances && previous.settlementFloor !== undefined && oldSlots && !newSlots &&
      next.fundsStatus === "fresh" && next.positionsStatus === "fresh") return previous;
  if (sameBalances && oldSlots && newSlots) {
    const older = (oldSlot: string, newSlot: string | undefined) =>
      /^\d+$/u.test(oldSlot) && (newSlot === undefined || !/^\d+$/u.test(newSlot) || BigInt(newSlot) < BigInt(oldSlot));
    if (older(oldSlots.sol, newSlots.sol) || Object.entries(oldSlots.tokenPrograms).some(([program, slot]) => older(slot, newSlots.tokenPrograms[program])) ||
        previous.focusedSlots !== undefined && (older(previous.focusedSlots.sol, newSlots.sol) ||
          Object.values(previous.focusedSlots.mints).some(slot => Object.keys(oldSlots.tokenPrograms).some(program => older(slot, newSlots.tokenPrograms[program])))) ||
        previous.settlementFloor !== undefined && (older(previous.settlementFloor, newSlots.sol) ||
          Object.keys(oldSlots.tokenPrograms).some(program => older(previous.settlementFloor!, newSlots.tokenPrograms[program])))) {
      return previous;
    }
  }

  const keepPositions = next.positionsStatus === "unavailable" &&
    (previous.positionsStatus === "fresh" || previous.positionsStatus === "stale");
  const keepFunds = next.fundsStatus === "unavailable" &&
    (previous.fundsStatus === "fresh" || previous.fundsStatus === "stale");
  if (!keepPositions && !keepFunds) return next;
  if (previous.settlementFloor !== undefined) {
    // Partial failures must not discard the overlay's slot floor and allow a
    // later pre-settlement response to replace it.
    return { ...previous, associationVerifiedAt: next.associationVerifiedAt,
      fundsStatus: "stale", positionsStatus: "stale" };
  }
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
