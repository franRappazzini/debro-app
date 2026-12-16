import type { MarketAsset } from "../../lib/market-data/contract.mts";
import type { DemoAsset } from "./broker-data.mts";
export const researchHref = (id: string) => `/assets/${encodeURIComponent(id)}?network=mainnet`;
export function numeric(value: string | null): number | null {
  if (value === null) return null;
  const n = Number(value);
  if (!Number.isFinite(n) || (n === 0 && /[1-9]/u.test(value.split(/[eE]/u)[0]))) return null;
  return n;
}
export function marketView(asset: MarketAsset): DemoAsset {
  return { id: asset.assetId, ticker: asset.symbol, name: asset.name, underlying: "", exchange: "Solana",
    type: asset.classification === "stock" || asset.classification === "etf" ? asset.classification : null,
    logo: asset.imageUrl, priceScope: asset.priceScope, priceUsd: numeric(asset.indicativePriceUsd), change: numeric(asset.change24hPercent),
    returns: asset.returns ?? null, sparkline7d: asset.sparkline7d ?? null,
    volume24hUsd: asset.volume24hUsd, marketCapUsd: asset.marketCapUsd, liquidityUsd: asset.liquidityUsd };
}
export function marketPrice(value: string | null): string {
  const n = numeric(value); if (n === null || n < 0) return "—";
  return new Intl.NumberFormat("en-US", n > 0 && n < 0.01
    ? { style: "currency", currency: "USD", maximumSignificantDigits: 6 }
    : { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);
}
export function marketPercent(value: string | null): string {
  const n = numeric(value); if(n === null) return "—";
  const rounded=Number(n.toFixed(2));
  return `${rounded > 0 ? "+" : ""}${(rounded === 0 ? 0 : rounded).toFixed(2)}%`;
}
export function marketCompact(value: string | null): string {
  const n=numeric(value); return n === null || n < 0 ? "—" : new Intl.NumberFormat("en-US",{style:"currency",currency:"USD",notation:"compact",maximumFractionDigits:2}).format(n);
}
export function searchMarket<T extends Pick<MarketAsset, "name" | "symbol">>(query: string, assets: readonly T[]): T[] {
 const term=query.trim().toLocaleLowerCase("en");
 return term ? assets.filter(asset=>`${asset.name} ${asset.symbol}`.toLocaleLowerCase("en").includes(term)) : [];
}
