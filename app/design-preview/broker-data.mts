import assetFixtures from "./broker-assets.json" with { type: "json" };
export type DemoAsset = {
  id: string; ticker: string; name: string; underlying: string; exchange: string | null;
  type: "stock" | "etf" | null; logo: string | null; priceUsd: number | null; change: number | null;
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
export const brokerNavigation = [
  { id: "home", href: "/design-preview", label: "broker.nav.home" },
  { id: "discover", href: "/design-preview/discover", label: "broker.nav.discover" },
  { id: "portfolio", href: "/design-preview/portfolio", label: "broker.nav.portfolio" },
  { id: "watchlist", href: null, label: "broker.nav.watchlist" },
] as const;
export function activeNavigation(pathname: string) {
  return brokerNavigation.find(item => item.href === pathname)?.id ?? null;
}
