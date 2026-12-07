import { fundsFresh, portfolioDisplayFreshness } from "./funds-view.mts";
import type { Portfolio, Position } from "./holdings.mts";
import type { MarketAsset } from "../market-data/contract.mts";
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

/** CoinGecko does not declare scaled-UI price units; a unit multiplier makes either interpretation identical. */
export function compatibleMarketValuation(position: Position, market: MarketAsset | undefined) {
  if (!market || market.network !== "solana-mainnet" || market.assetId !== position.asset.id ||
      position.asset.verification !== "verified" || !position.asset.mint || market.mint !== position.asset.mint || market.priceScope !== "individual_xstock" ||
      market.priceFreshness !== "fresh" || market.indicativePriceUsd === null || position.multiplier !== 1 ||
      position.uiAmount !== position.baseAmount || !/^(0|[1-9]\d*)$/u.test(position.rawAmount) ||
      !/^(?:\d+)(?:\.\d+)?(?:e[+-]?\d+)?$/iu.test(market.indicativePriceUsd) ||
      BigInt(position.rawAmount) > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  const price = Number(market.indicativePriceUsd), quantity = Number(position.baseAmount);
  if (!Number.isFinite(price) || price < 0 || !Number.isFinite(quantity) || quantity < 0) return null;
  const value = quantity * price;
  return Number.isFinite(value) ? { price, value } : null;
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
