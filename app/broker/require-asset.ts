import "server-only";
import { cache } from "react";
import { notFound } from "next/navigation";
import { getCatalog } from "@/lib/xstocks/server";
import { findCatalogAsset } from "./catalog-presentation.mts";

// Only a fresh, successful catalog can establish absence. Outages and stale
// snapshots retain the existing protected unavailable/recovery behavior.
export const requireAssetIfKnown = cache(async (id: string) => {
  const catalog = await getCatalog();
  if (catalog.status === "fresh" && !findCatalogAsset(id, catalog.assets)) notFound();
});
