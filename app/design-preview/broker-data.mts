export type DemoAsset = {
  id: string; ticker: string; name: string; underlying: string; exchange: string;
  type: "stock" | "etf" | null; logo: string; priceUsd: number | null; change: number | null;
};
// Identity and logos: issuer product pages, recorded in public/demo-assets/sources.json.
// Quotes and quantities are deterministic illustrative fixtures, never market data.
export const brokerAssets: readonly DemoAsset[] = [
  { id: "apple", ticker: "AAPLx", name: "Apple xStock", underlying: "AAPL", exchange: "NASDAQ", type: "stock", logo: "/demo-assets/apple.png", priceUsd: 210, change: null },
  { id: "nvidia", ticker: "NVDAx", name: "NVIDIA xStock", underlying: "NVDA", exchange: "NASDAQ", type: "stock", logo: "/demo-assets/nvidia.png", priceUsd: 140, change: null },
  { id: "tesla", ticker: "TSLAx", name: "Tesla xStock", underlying: "TSLA", exchange: "NASDAQ", type: "stock", logo: "/demo-assets/tesla.png", priceUsd: 350, change: null },
];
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
    const value = asset?.priceUsd == null || !Number.isFinite(asset.priceUsd) || !Number.isFinite(holding.quantity) || holding.quantity < 0
      ? null : asset.priceUsd * holding.quantity;
    return { ...holding, asset, value };
  }).sort((a, b) => (b.value ?? -1) - (a.value ?? -1));
  return { positions, total: positions.some(position => position.value === null) ? null : positions.reduce((sum, position) => sum + position.value!, 0) };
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
