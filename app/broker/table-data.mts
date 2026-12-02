import { brokerAssets, type DemoAsset } from "./broker-data.mts";
import { sortFinancialRows, type SortState } from "./sorting.mts";
export { sortFinancialRows, toggleSort } from "./sorting.mts";
export type { SortKey, SortState } from "./sorting.mts";
export type FinancialRow = { asset: DemoAsset; quantity?: number | string; value?: number | null };
export type DiscoverSortKey = "asset" | "type" | "market" | "price";
export type DiscoverState = {
  query: string;
  category: "all" | "stock" | "etf";
  page: number;
  sort: { key: DiscoverSortKey; direction: SortState["direction"] };
};
export const pageSize = 25;
export function readDiscoverState(params: Pick<URLSearchParams, "get">): DiscoverState {
  const category = params.get("category");
  const page = Number(params.get("page") ?? 1);
  const requested = params.get("sort");
  // Price sorting is temporarily disabled: reference prices are fetched for the
  // visible page, not the complete catalog. Legacy price/change (and any
  // unknown) values resolve to a deterministic ticker A–Z order.
  const key: DiscoverSortKey = requested === "type" || requested === "market" || requested === "price" ? requested : "asset";
  const legacy = requested !== null && requested !== key;
  return {
    query: params.get("q") ?? "",
    category: category === "stock" || category === "etf" ? category : "all",
    page: Number.isSafeInteger(page) && page > 0 ? page : 1,
    sort: {
      key,
      direction: legacy || params.get("direction") !== "descending" ? "ascending" : "descending",
    },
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
export function selectDiscoverPage(state: DiscoverState, assets: readonly DemoAsset[] = brokerAssets) {
  const query = state.query.trim().toLocaleLowerCase("en");
  const filtered = assets.filter(asset => (state.category === "all" || asset.type === state.category) && `${asset.ticker} ${asset.name} ${asset.underlying}`.toLocaleLowerCase("en").includes(query));
  const rows = sortFinancialRows(filtered.map(asset => ({ asset })), state.sort);
  const total = rows.length;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(state.page, pages);
  return { rows: rows.slice((page - 1) * pageSize, page * pageSize), total, pages, page };
}
