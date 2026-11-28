import { brokerAssets, type DemoAsset } from "./broker-data.mts";
export type SortKey = "asset" | "type" | "market" | "price" | "change" | "quantity" | "value";
export type SortState = { key: SortKey; direction: "ascending" | "descending" };
export type FinancialRow = { asset: DemoAsset; quantity?: number | string; value?: number | null; priceNote?: string };
export type DiscoverState = { query: string; category: "all" | "stock" | "etf"; page: number; sort: SortState };
export const pageSize = 25;
const discoverKeys: SortKey[] = ["asset", "type", "market", "price", "change"];
export function readDiscoverState(params: Pick<URLSearchParams, "get">): DiscoverState {
  const category = params.get("category");
  const key = params.get("sort") as SortKey;
  const page = Number(params.get("page") ?? 1);
  return {
    query: params.get("q") ?? "",
    category: category === "stock" || category === "etf" ? category : "all",
    page: Number.isSafeInteger(page) && page > 0 ? page : 1,
    sort: { key: discoverKeys.includes(key) ? key : "asset", direction: params.get("direction") === "descending" ? "descending" : "ascending" },
  };
}
export function discoverQuery(state: DiscoverState) {
  const params = new URLSearchParams();
  if (state.query) params.set("q", state.query);
  if (state.category !== "all") params.set("category", state.category);
  if (state.sort.key !== "asset") params.set("sort", state.sort.key);
  if (state.sort.direction !== "ascending") params.set("direction", state.sort.direction);
  if (state.page > 1) params.set("page", String(state.page));
  return params.toString();
}
export function toggleSort(sort: SortState, key: SortKey): SortState {
  return { key, direction: sort.key === key && sort.direction === "ascending" ? "descending" : "ascending" };
}
function sortValue(row: FinancialRow, key: SortKey) {
  switch (key) {
    case "asset": return row.asset.ticker;
    case "type": return row.asset.type;
    case "market": return row.asset.exchange;
    case "price": return row.asset.priceUsd;
    case "change": return row.asset.change;
    case "quantity": return row.quantity;
    case "value": return row.value;
  }
}
export function sortFinancialRows<Row extends FinancialRow>(rows: readonly Row[], sort: SortState) {
  const collator = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
  return [...rows].sort((a, b) => {
    const av = sortValue(a, sort.key), bv = sortValue(b, sort.key);
    // Unknown values stay last in either direction; ties use ticker A–Z.
    if (av == null && bv != null) return 1;
    if (bv == null && av != null) return -1;
    let comparison = av == null || bv == null ? 0 : typeof av === "number" && typeof bv === "number" ? av - bv : collator.compare(String(av), String(bv));
    if (sort.key === "quantity" && av != null && bv != null) {
      const [aw, af = ""] = String(av).split("."), [bw, bf = ""] = String(bv).split(".");
      const places = Math.max(af.length, bf.length);
      const ai = BigInt(aw + af.padEnd(places, "0")), bi = BigInt(bw + bf.padEnd(places, "0"));
      comparison = ai < bi ? -1 : ai > bi ? 1 : 0;
    }
    return comparison * (sort.direction === "ascending" ? 1 : -1) || collator.compare(a.asset.ticker, b.asset.ticker);
  });
}
export function selectDiscoverPage(state: DiscoverState, assets: readonly DemoAsset[] = brokerAssets) {
  const query = state.query.trim().toLocaleLowerCase("en");
  const filtered = assets.filter(asset => (state.category === "all" || asset.type === state.category) && `${asset.ticker} ${asset.name} ${asset.underlying}`.toLocaleLowerCase("en").includes(query));
  const rows = sortFinancialRows(filtered.map(asset => ({ asset })), state.sort);
  const total = rows.length;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(state.page, pages);
  return { rows: rows.slice((page - 1) * pageSize, page * pageSize), total, pages, page };
}
