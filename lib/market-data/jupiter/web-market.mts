import { walletNetworks } from "../../portfolio/networks.mts";
import { SOL_FEE_MINT } from "../../transactions/jupiter-economics.mts";
import type { MarketAsset, MarketDataResult } from "../contract.mts";
import { verifiedCatalog } from "../verified-catalog.mts";
import type { createJupiterMarketAdapters } from "./adapter.mts";

const byId = new Map(verifiedCatalog.map(asset => [asset.assetId, asset]));

export function createJupiterWebMarket(adapters: ReturnType<typeof createJupiterMarketAdapters>, now = Date.now) {
  return async (ids?: readonly string[], options?: { signal?: AbortSignal }): Promise<MarketDataResult> => {
    const assets = ids ? [...new Set(ids)].flatMap(id => {
      const asset = byId.get(id);
      return asset ? [asset] : [];
    }) : verifiedCatalog;
    const mints = assets.map(asset => asset.mint);
    const signal = options?.signal;
    const [prices, metadata, statistics] = await Promise.all([
      adapters.price(ids ? mints : [...mints, SOL_FEE_MINT, walletNetworks.mainnet.usdcMint], signal),
      adapters.metadata(mints, signal),
      adapters.statistics(mints, signal),
    ]);
    const pricesByMint = new Map(prices.map(row => [row.mint, row]));
    const metadataByMint = new Map(metadata.map(row => [row.mint, row]));
    const statisticsByMint = new Map(statistics.map(row => [row.mint, row]));
    return { provider: "jupiter", retrievedAt: now(), assets: assets.map((asset): MarketAsset => {
      const priceRow = pricesByMint.get(asset.mint);
      const metadataRow = metadataByMint.get(asset.mint);
      const statsRow = statisticsByMint.get(asset.mint);
      const price = priceRow?.status === "unavailable" ? undefined : priceRow?.observation;
      const meta = metadataRow?.status === "unavailable" ? undefined : metadataRow?.observation;
      const stats = statsRow?.status === "unavailable" ? undefined : statsRow?.observation;
      const cap = stats?.value.tokenMarketCapUsd ?? null;
      const fdv = stats?.value.tokenFullyDilutedValuationUsd ?? null;
      const liquidity = stats?.value.tokenLiquidityUsd ?? null;
      const available = price || cap !== null || fdv !== null || liquidity !== null;
      return {
        assetId: asset.assetId, mint: asset.mint, network: asset.network,
        name: asset.name, symbol: asset.symbol, imageUrl: null,
        classification: asset.classification, classificationStatus: asset.classificationStatus,
        provider: "jupiter", priceBlockId: price?.value.blockId ?? null,
        indicativePriceUsd: price?.value.usdPrice ?? null,
        change24hPercent: price?.value.change24hPercent?.toString() ?? null,
        priceScope: price ? "individual_xstock" : null,
        priceUnitCompatibility: "unverified", eligibleForValuation: false,
        marketCapUsd: cap?.toString() ?? null,
        liquidityUsd: liquidity?.toString() ?? null,
        fullyDilutedValuationUsd: fdv?.toString() ?? null,
        volume24hUsd: null, onchainValuation: null, returns: null, sparkline7d: null,
        providerTimestamp: null, providerTimestampSource: null,
        retrievedAt: price?.retrievedAt ?? null,
        priceRetrievedAt: price?.retrievedAt ?? null,
        statisticsRetrievedAt: stats?.retrievedAt ?? null,
        metadataRetrievedAt: meta?.retrievedAt ?? null,
        priceFreshness: priceRow?.status ?? "unavailable",
        statisticsFreshness: statsRow?.status ?? "unavailable",
        metadataFreshness: metadataRow?.status ?? "unavailable",
        freshness: !available ? "unavailable" :
          [priceRow, statsRow, metadataRow].some(row => row?.status === "stale") ? "stale" : "fresh",
        availability: available ? "partial" : "unavailable",
      };
    }) };
  };
}
