export type AssetClass = "stock" | "etf" | "unknown";
export type Availability = "available" | "partial" | "unavailable";
export type Freshness = "fresh" | "stale" | "unavailable";
export type PriceUnitCompatibility = "unverified";
/** Multi-period percentage returns from the same observation as the headline price. */
export type MarketReturns = {
  change7dPercent: string | null; change30dPercent: string | null; change1yPercent: string | null;
};
/** Validated 7-day price series, in provider order, from the same observation as the headline price. */
export type MarketSparkline = readonly number[];
export type MarketAsset = {
  assetId: string; symbol: string; name: string; classification: AssetClass;
  network: "solana-mainnet"; mint: string; imageUrl: string | null;
  indicativePriceUsd: string | null; change24hPercent: string | null;
  returns?: MarketReturns | null; sparkline7d?: MarketSparkline | null;
  volume24hUsd: string | null; marketCapUsd: string | null;
  liquidityUsd: string | null; fullyDilutedValuationUsd: string | null;
  retrievedAt: number | null; providerTimestamp: string | null;
  priceScope: "individual_xstock" | "aggregated_rwa" | null;
  metadataRetrievedAt: number | null; priceRetrievedAt: number | null; statisticsRetrievedAt: number | null;
  availability: Availability; freshness: Freshness;
  metadataFreshness: Freshness; priceFreshness: Freshness; statisticsFreshness: Freshness;
  providerTimestampSource: "coin_last_updated" | "rwa_tokenized_last_updated" | null;
  priceUnitCompatibility: PriceUnitCompatibility; eligibleForValuation: false;
  onchainValuation?: { priceUsd: string; rawSupply: string; normalizedSupply: string; fdvUsd: string } | null;
};
export type MarketDataResult = { assets: MarketAsset[]; retrievedAt: number };

export const marketPriceMs = 60_000;
export const marketMetadataMs = 24 * 60 * 60_000;
export const marketStatisticsMs = 5 * 60_000;

function sameMarketAsset(left: MarketAsset, right: MarketAsset) {
  return left.assetId === right.assetId && left.mint === right.mint && left.network === right.network;
}

/** Compare observations only within the same feed and declared price unit. */
export function hasNewerMarketPrice(candidate: MarketAsset | undefined, current: MarketAsset | undefined) {
  if (!candidate || candidate.indicativePriceUsd === null || candidate.priceRetrievedAt === null) return false;
  if (current && !sameMarketAsset(candidate, current)) return false;
  if (!current || current.indicativePriceUsd === null || current.priceRetrievedAt === null) return true;

  if (candidate.priceScope !== null && candidate.priceScope === current.priceScope &&
      candidate.priceUnitCompatibility === current.priceUnitCompatibility &&
      (candidate.providerTimestampSource === current.providerTimestampSource ||
        candidate.providerTimestampSource === null || current.providerTimestampSource === null)) {
    const observed = Date.parse(candidate.providerTimestamp ?? "");
    const currentObserved = Date.parse(current.providerTimestamp ?? "");
    if (Number.isFinite(observed) && Number.isFinite(currentObserved)) {
      if (observed !== currentObserved) return observed > currentObserved;
    } else if (Number.isFinite(observed) !== Number.isFinite(currentObserved)) {
      return Number.isFinite(observed);
    }
  }
  return candidate.priceRetrievedAt > current.priceRetrievedAt;
}

/** Keep each independently observed dataset when another request cannot refresh it. */
export function mergeMarketAsset(previous: MarketAsset | undefined, next: MarketAsset): MarketAsset {
  if (!previous || !sameMarketAsset(previous, next)) return next;
  const newer = (before: number | null, after: number | null) => before !== null && (after === null || before > after);
  const price = hasNewerMarketPrice(previous, next) ? previous : next;
  const stats = newer(previous.statisticsRetrievedAt, next.statisticsRetrievedAt) ? previous : next;
  const metadata = newer(previous.metadataRetrievedAt, next.metadataRetrievedAt) ? previous : next;
  return { ...next,
    name: metadata.name, imageUrl: metadata.imageUrl, metadataRetrievedAt: metadata.metadataRetrievedAt, metadataFreshness: metadata.metadataFreshness,
    indicativePriceUsd: price.indicativePriceUsd, change24hPercent: price.change24hPercent,
    returns: price.returns ?? null, sparkline7d: price.sparkline7d ?? null,
    priceRetrievedAt: price.priceRetrievedAt, priceScope: price.priceScope, priceFreshness: price.priceFreshness,
    providerTimestamp: price.providerTimestamp, providerTimestampSource: price.providerTimestampSource,
    volume24hUsd: stats.volume24hUsd, marketCapUsd: stats.marketCapUsd, liquidityUsd: stats.liquidityUsd,
    fullyDilutedValuationUsd: stats.fullyDilutedValuationUsd, statisticsRetrievedAt: stats.statisticsRetrievedAt, statisticsFreshness: stats.statisticsFreshness,
    onchainValuation: stats.onchainValuation,
  };
}
