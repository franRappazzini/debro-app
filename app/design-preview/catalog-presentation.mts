import type { Asset } from "../../lib/xstocks/catalog.mts";
import { brokerAssets } from "./broker-data.mts";
import { instrumentDetails } from "./chart-data.mts";

// Old holding/deep-link paths are aliases only: never merge fixture metadata/prices.
export function findCatalogAsset(id: string, assets: readonly Asset[]) {
  const legacyTicker = brokerAssets.find(asset => asset.id === id)?.ticker;
  return assets.find(asset => asset.id === id || asset.ticker === legacyTicker);
}
export function catalogCharts(asset: Asset) {
  const fixture = brokerAssets.find(item => item.underlying === asset.underlying && item.exchange === asset.exchange);
  const reviewed = instrumentDetails.find(item => item.id === fixture?.id && item.underlyingIsin === asset.underlyingIsin && item.underlyingIsin !== null);
  return {
    // Token market is retained only when issuer identity also matches.
    tokenChart: fixture?.ticker === asset.ticker && reviewed?.tokenIsin === asset.tokenIsin ? reviewed.tokenChart : null,
    underlyingChart: reviewed?.underlyingChart ?? null,
  };
}
