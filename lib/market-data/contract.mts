export type AssetClass = "stock" | "etf" | "unknown";
export type Availability = "available" | "partial" | "unavailable";
export type Freshness = "fresh" | "stale" | "unavailable";
export type PriceUnitCompatibility = "unverified";
/** Multi-period percentage returns from the same observation as the headline price. */
export type MarketReturns = {
  change7dPercent: string | null; change30dPercent: string | null; change1yPercent: string | null;
};
/**
 * Validated 7-day price series in provider order. `undefined` means the
 * provider response omitted the series (for example `sparkline=false`), `null`
 * means it was explicitly unavailable or incompatible with the headline price.
 */
export type MarketSparkline = readonly number[];
export type MarketAsset = {
  provider?: "jupiter"; priceBlockId?: number | null; classificationStatus?: "verified" | "missing" | "conflicting";
  assetId: string; symbol: string; name: string; classification: AssetClass;
  network: "solana-mainnet"; mint: string; imageUrl: string | null;
  indicativePriceUsd: string | null; change24hPercent: string | null;
  returns?: MarketReturns | null; sparkline7d?: MarketSparkline | null;
  /** Retrieval time of the series observation, kept independently of price refreshes. */
  sparklineRetrievedAt?: number | null;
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
export type MarketDataResult = { assets: MarketAsset[]; retrievedAt: number; provider?: "jupiter" };

export const marketPriceMs = 60_000;
export const marketMetadataMs = 24 * 60 * 60_000;
export const marketStatisticsMs = 5 * 60_000;
/** Normal display retention for an aged market observation. */
export const marketRetentionMs = 15 * 60_000;
/**
 * Display-only retention for the last compatible indicative valuation. It is
 * deliberately longer than the market panel's 15-minute window so an idle or
 * offline session can keep an honestly labelled last-known value instead of
 * blanking. It never extends execution or trading evidence.
 */
export const marketValuationRetentionMs = 24 * 60 * 60_000;

function sameMarketAsset(left: MarketAsset, right: MarketAsset) {
  return left.assetId === right.assetId && left.mint === right.mint && left.network === right.network;
}

/** Compare observations only within the same feed and declared price unit. */
export function hasNewerMarketPrice(candidate: MarketAsset | undefined, current: MarketAsset | undefined) {
  if (!candidate || candidate.indicativePriceUsd === null || candidate.priceRetrievedAt === null) return false;
  if (current && (!sameMarketAsset(candidate, current) || candidate.provider !== current.provider)) return false;
  if (!current || current.indicativePriceUsd === null || current.priceRetrievedAt === null) return true;

  if (candidate.provider === "jupiter" && candidate.priceBlockId != null && current.priceBlockId != null &&
      candidate.priceBlockId !== current.priceBlockId) return candidate.priceBlockId > current.priceBlockId;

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

type SeriesState = "present" | "omitted" | "unavailable";

function seriesState(asset: MarketAsset): SeriesState {
  if (asset.sparkline7d === undefined) return "omitted";
  return asset.sparkline7d !== null && asset.sparkline7d.length >= 2 ? "present" : "unavailable";
}

/**
 * Keep each independently observed dataset when another request cannot refresh
 * it. The 7-day series is merged on its own: a newer targeted refresh that
 * omits it (sparkline=false) keeps the last compatible series and its retrieval
 * time, while an explicitly unavailable series or an incompatible headline
 * basis clears it. Out-of-order responses never replace newer series evidence.
 */
export function mergeMarketAsset(previous: MarketAsset | undefined, next: MarketAsset, now = Date.now()): MarketAsset {
  if (!previous || !sameMarketAsset(previous, next) || previous.provider !== next.provider) return next;
  if (next.provider === "jupiter") {
    // Each server instance already reconciles omissions and stale fallback.
    // A different instance can still deliver an older comparable block.
    if (previous.priceBlockId == null || next.priceBlockId == null ||
        previous.priceBlockId <= next.priceBlockId || previous.priceRetrievedAt === null ||
        now - previous.priceRetrievedAt > marketRetentionMs ||
        previous.indicativePriceUsd === null || next.indicativePriceUsd === null) return next;
    return { ...next, indicativePriceUsd: previous.indicativePriceUsd, change24hPercent: previous.change24hPercent,
      retrievedAt: previous.retrievedAt, priceRetrievedAt: previous.priceRetrievedAt, priceBlockId: previous.priceBlockId, priceScope: previous.priceScope,
      priceFreshness: now - previous.priceRetrievedAt < marketPriceMs ? "fresh" : "stale" };
  }
  const newer = (before: number | null, after: number | null) => before !== null && (after === null || before > after);
  const price = hasNewerMarketPrice(previous, next) ? previous : next;
  const nextIsNewer = price === next;
  const stats = newer(previous.statisticsRetrievedAt, next.statisticsRetrievedAt) ? previous : next;
  const metadata = newer(previous.metadataRetrievedAt, next.metadataRetrievedAt) ? previous : next;
  const previousSeries = seriesState(previous) === "present" ? previous : null;
  const nextSeries = seriesState(next);
  // An aggregated RWA headline price has no compatible individual-token series.
  const incompatible = price.priceScope === "aggregated_rwa";
  const series = incompatible ? null
    : nextSeries === "omitted" ? previousSeries ?? next
    : nextSeries === "unavailable" ? nextIsNewer || !previousSeries ? next : previousSeries
    : nextIsNewer || !previousSeries ? next : previousSeries;
  return { ...next,
    name: metadata.name, imageUrl: metadata.imageUrl, metadataRetrievedAt: metadata.metadataRetrievedAt, metadataFreshness: metadata.metadataFreshness,
    indicativePriceUsd: price.indicativePriceUsd, change24hPercent: price.change24hPercent,
    returns: price.returns ?? null,
    sparkline7d: incompatible ? null : series?.sparkline7d,
    sparklineRetrievedAt: incompatible ? null : series?.sparklineRetrievedAt ?? null,
    priceRetrievedAt: price.priceRetrievedAt, priceScope: price.priceScope, priceFreshness: price.priceFreshness,
    providerTimestamp: price.providerTimestamp, providerTimestampSource: price.providerTimestampSource,
    volume24hUsd: stats.volume24hUsd, marketCapUsd: stats.marketCapUsd, liquidityUsd: stats.liquidityUsd,
    fullyDilutedValuationUsd: stats.fullyDilutedValuationUsd, statisticsRetrievedAt: stats.statisticsRetrievedAt, statisticsFreshness: stats.statisticsFreshness,
    onchainValuation: stats.onchainValuation,
  };
}
