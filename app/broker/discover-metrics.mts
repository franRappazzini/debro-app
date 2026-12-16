import type { DiscoverSortKey } from "./table-data.mts";

/** Secondary metrics available through the compact column control. */
export const discoverMetricKeys = ["change", "change7d", "change30d", "change1y", "volume", "cap", "liquidity"] as const;
export type DiscoverMetricKey = (typeof discoverMetricKeys)[number];

/** 24h change already sits under the price; 7d and 30d are the default columns. */
export const defaultDiscoverMetrics: readonly DiscoverMetricKey[] = ["change7d", "change30d"];

/** Columns always present; every other metric is selected through the control. */
export type FixedDiscoverColumn = "asset" | "type" | "price" | "sparkline";

/** Absent keeps the defaults; an explicit empty value selects no metric columns. */
export function parseDiscoverMetrics(value: string | null): DiscoverMetricKey[] {
  if (value === null) return [...defaultDiscoverMetrics];
  return [...new Set(value.split(",").filter((key): key is DiscoverMetricKey => (discoverMetricKeys as readonly string[]).includes(key)))];
}

export function discoverMetricsQuery(metrics: readonly DiscoverMetricKey[]): string {
  return metrics.join(",");
}

export type DiscoverColumnKey = FixedDiscoverColumn | DiscoverMetricKey;

/** Selected metric columns between Price and the sparkline, with 24h first. */
export function discoverColumnKeys(metrics: readonly DiscoverMetricKey[]): DiscoverColumnKey[] {
  const selected = discoverMetricKeys.filter((key) => metrics.includes(key));
  return ["asset", "type", "price", ...selected, "sparkline"];
}

/** Sort keys offered in the compact selects: identity, price, then every metric. */
export const discoverSortKeyOrder: readonly DiscoverSortKey[] = ["asset", "type", "market", "price", ...discoverMetricKeys];

export function nextSortDirection(key: DiscoverSortKey, current: { key: DiscoverSortKey; direction: "ascending" | "descending" }): "ascending" | "descending" {
  return current.key === key && current.direction === "ascending" ? "descending" : "ascending";
}
