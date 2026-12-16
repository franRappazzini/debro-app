import "server-only";
import { cache } from "react";
import { notFound } from "next/navigation";
import { getCatalog } from "@/lib/xstocks/server";
import { verifiedAssets } from "@/lib/market-data/verified-assets.mts";
import { findCatalogAsset } from "./catalog-presentation.mts";

// Only a fresh, successful catalog can establish absence. Outages and stale
// snapshots retain the existing protected unavailable/recovery behavior.
export const requireAssetIfKnown = cache(async (id: string) => {
  if (verifiedAssets.some(asset => asset.assetId === id)) return;
  const catalog = await getCatalog();
  if (catalog.status === "fresh" && !findCatalogAsset(id, catalog.assets)) notFound();
});
