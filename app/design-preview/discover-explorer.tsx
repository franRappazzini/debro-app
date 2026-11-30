"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useIsFetching, useQueryClient } from "@tanstack/react-query";
import { catalogOptions } from "@/lib/data/queries.mts";
import type { Catalog } from "@/lib/xstocks/catalog.mts";
import { useSnapshotStatus } from "./catalog-status";
import { useReferencePrices } from "./reference-prices";
import DiscoverPanel from "./discover-panel";
import {
  discoverQuery,
  readDiscoverState,
  selectDiscoverPage,
  type DiscoverState,
} from "./table-data.mts";

/**
 * Binds the existing catalog and indicative-reference-price queries to the
 * presentational Discover panel. Sorting, filtering and pagination stay in the
 * existing URL-backed Discover state.
 */
export default function DiscoverExplorer({ catalog }: { catalog: Catalog }) {
  const params = useSearchParams();
  const router = useRouter();
  const client = useQueryClient();
  const state = readDiscoverState(params);
  const status = useSnapshotStatus(catalog);

  const allAssets = status === "error" ? [] : catalog.assets;
  const result = selectDiscoverPage(state, allAssets);
  // `selectDiscoverPage` keeps the existing demo-row shape; resolve the visible
  // page back to the full catalog asset so reference prices use the verified
  // issuer/mint identity and no field is dropped.
  const byId = new Map(allAssets.map((asset) => [asset.id, asset]));
  const pageAssets = result.rows.flatMap((row) => {
    const asset = byId.get(row.asset.id);
    return asset ? [asset] : [];
  });
  const prices = useReferencePrices(pageAssets);
  const rows = pageAssets.map((asset) => ({
    asset: { ...asset, priceUsd: prices.get(asset.id) ?? null },
  }));
  const refreshing = useIsFetching({ queryKey: catalogOptions.queryKey }) > 0;

  function update(patch: Partial<DiscoverState>) {
    // Native history updates integrate with Next's router without a data
    // request. Any filter/search/sort change resets to the first page.
    const query = discoverQuery({ ...state, page: 1, ...patch });
    window.history.replaceState(null, "", `${location.pathname}${query ? `?${query}` : ""}`);
  }

  function refresh() {
    void client.invalidateQueries({ queryKey: catalogOptions.queryKey });
  }

  return (
    <DiscoverPanel
      catalog={catalog}
      status={status}
      state={state}
      result={result}
      rows={rows}
      refreshing={refreshing}
      onUpdate={update}
      onRefresh={refresh}
      onNavigate={(id) => router.push(`/design-preview/assets/${id}`)}
    />
  );
}
