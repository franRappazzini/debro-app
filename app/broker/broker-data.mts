import assetFixtures from "./broker-assets.json" with { type: "json" };
export type DemoAsset = {
  id: string; ticker: string; name: string; underlying: string; exchange: string | null;
  type: "stock" | "etf" | null; priceScope?: "individual_xstock" | "aggregated_rwa" | null; logo: string | null; priceUsd: number | null; change: number | null;
  /** Same-observation multi-period returns and 7-day series; absent when unavailable. */
  returns?: { change7dPercent: string | null; change30dPercent: string | null; change1yPercent: string | null } | null;
  sparkline7d?: readonly number[] | null;
  volume24hUsd?: string | null; marketCapUsd?: string | null; liquidityUsd?: string | null;
};
// Identity and locally stored logos are sourced from issuer product pages.
// Prices are deterministic layout fixtures; change data remains unavailable.
export const brokerAssets: readonly DemoAsset[] = assetFixtures.map(asset => ({
  ...asset, exchange: asset.exchange?.toUpperCase() ?? null,
  type: asset.type === "stock" || asset.type === "etf" ? asset.type : null,
}));
export type Holding = { assetId: string; quantity: number };
export const demoHoldings: readonly Holding[] = [
  { assetId: "apple", quantity: 12 }, { assetId: "nvidia", quantity: 15 }, { assetId: "tesla", quantity: 4 },
];
export function searchBrokerAssets(query: string) {
  const normalized = query.trim().toLocaleLowerCase("en");
  if (!normalized) return [];
  return brokerAssets.filter(asset => `${asset.ticker} ${asset.name} ${asset.underlying}`.toLocaleLowerCase("en").includes(normalized));
}
export function valueHoldings(holdings: readonly Holding[], assets: readonly DemoAsset[] = brokerAssets) {
  const positions = holdings.map(holding => {
    const asset = assets.find(asset => asset.id === holding.assetId);
    const value = asset?.priceUsd == null || !Number.isFinite(asset.priceUsd) || asset.priceUsd < 0 || !Number.isFinite(holding.quantity) || holding.quantity < 0
      ? null : asset.priceUsd * holding.quantity;
    return { ...holding, asset, value: value !== null && Number.isFinite(value) ? value : null };
  }).sort((a, b) => (b.value ?? -1) - (a.value ?? -1));
  const total = positions.some(position => position.value === null) ? null : positions.reduce((sum, position) => sum + position.value!, 0);
  return { positions, total: total !== null && Number.isFinite(total) ? total : null };
}
// One typed navigation source, shared with the application shell.
export { shellNavigation as brokerNavigation, activeNavigation } from "../../components/shell/navigation.mts";
