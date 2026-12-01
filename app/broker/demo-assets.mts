import { getI18n, type MessageKey } from "../../lib/i18n/index.mts";

export const sectorLabels = {
  technology: "preview.sector.technology",
  healthcare: "preview.sector.healthcare",
  industrials: "preview.sector.industrials",
  energy: "preview.sector.energy",
  financials: "preview.sector.financials",
} as const;

export type Sector = keyof typeof sectorLabels;
export type SectorFilter = "all" | "technology" | "healthcare";
export type SortDirection = "ascending" | "descending";
type AssetKey = Extract<MessageKey, `preview.asset.${string}`>;

// Entirely fictional layout fixtures. No issuer, mint, market or provider identity.
export const demoAssets = [
  { id: "northstar", name: "preview.asset.northstar.name", symbol: "preview.asset.northstar.symbol", initials: "preview.asset.northstar.initials", sector: "technology", price: 184.32, change: 0.0124 },
  { id: "meridian", name: "preview.asset.meridian.name", symbol: "preview.asset.meridian.symbol", initials: "preview.asset.meridian.initials", sector: "industrials", price: 92.15, change: -0.0068 },
  { id: "harbor", name: "preview.asset.harbor.name", symbol: "preview.asset.harbor.symbol", initials: "preview.asset.harbor.initials", sector: "energy", price: 89.64, change: -0.0142 },
  { id: "oakline", name: "preview.asset.oakline.name", symbol: "preview.asset.oakline.symbol", initials: "preview.asset.oakline.initials", sector: "healthcare", price: 146.28, change: 0.0036 },
  { id: "summit", name: "preview.asset.summit.name", symbol: "preview.asset.summit.symbol", initials: "preview.asset.summit.initials", sector: "financials", price: 78.9, change: 0.0094 },
  { id: "vertex", name: "preview.asset.vertex.name", symbol: "preview.asset.vertex.symbol", initials: "preview.asset.vertex.initials", sector: "technology", price: 215.06, change: 0.0081 },
] as const satisfies ReadonlyArray<{
  id: string; name: AssetKey; symbol: AssetKey; initials: AssetKey;
  sector: Sector; price: number; change: number;
}>;

export function selectDemoAssets(query: string, sector: SectorFilter, direction: SortDirection) {
  const { t, locale } = getI18n();
  const search = query.trim().toLocaleLowerCase(locale);
  const collator = new Intl.Collator(locale);
  return demoAssets.filter((asset) =>
    (sector === "all" || asset.sector === sector) &&
    `${t(asset.name)} ${t(asset.symbol)}`.toLocaleLowerCase(locale).includes(search),
  ).sort((a, b) => collator.compare(t(a.name), t(b.name)) * (direction === "ascending" ? 1 : -1));
}
