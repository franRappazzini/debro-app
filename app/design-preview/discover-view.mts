export type DiscoverViewStateKind = "unavailable" | "catalog-empty" | "filtered-empty" | "rows";

export interface DiscoverViewInput {
  /** Catalog snapshot status from the existing client-side expiry policy. */
  status: "fresh" | "stale" | "error";
  /** Number of assets in the successfully loaded catalog. */
  catalogAssets: number;
  /** Number of results after filters/search. */
  total: number;
}

/**
 * Keeps a retrieval failure, a genuinely empty catalog and a filtered empty
 * result distinct. An empty result under a successful load is never reported as
 * a catalog outage, and a failure never masquerades as zero matching assets.
 */
export function discoverViewState({ status, catalogAssets, total }: DiscoverViewInput): DiscoverViewStateKind {
  if (status === "error") return "unavailable";
  if (catalogAssets === 0) return "catalog-empty";
  if (total === 0) return "filtered-empty";
  return "rows";
}

/** Page range for the pagination summary; never fabricates a result count. */
export function discoverRange(page: number, pageSize: number, visible: number): { start: number; end: number } {
  if (!Number.isInteger(page) || page < 1 || !Number.isInteger(pageSize) || pageSize < 1 || visible < 0) {
    return { start: 0, end: 0 };
  }
  if (visible === 0) return { start: 0, end: 0 };
  const start = (page - 1) * pageSize + 1;
  return { start, end: start + visible - 1 };
}
