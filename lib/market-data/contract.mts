export type AssetClass = "stock" | "etf" | "unknown";
export type Availability = "available" | "partial" | "unavailable";
export type Freshness = "fresh" | "stale" | "unavailable";
export type PriceUnitCompatibility = "unverified";
export type MarketAsset = {
  assetId: string; symbol: string; name: string; classification: AssetClass;
  network: "solana-mainnet"; mint: string; imageUrl: string | null;
  indicativePriceUsd: string | null; change24hPercent: string | null;
  volume24hUsd: string | null; marketCapUsd: string | null;
  liquidityUsd: string | null; fullyDilutedValuationUsd: string | null;
  retrievedAt: number | null; providerTimestamp: string | null;
  metadataRetrievedAt: number | null; priceRetrievedAt: number | null; statisticsRetrievedAt: number | null;
  availability: Availability; freshness: Freshness;
  metadataFreshness: Freshness; priceFreshness: Freshness; statisticsFreshness: Freshness;
  providerTimestampSource: "metadata_last_updated" | null;
  priceUnitCompatibility: PriceUnitCompatibility; eligibleForValuation: false;
};
export type MarketDataResult = { assets: MarketAsset[]; retrievedAt: number };
export type MarketDataProvider = { getMarketData(): Promise<MarketDataResult> };
