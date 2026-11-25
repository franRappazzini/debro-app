"use client";
import DiscoverExplorer from "./discover-explorer";
import { useCatalog, unavailableCatalog } from "./catalog-query";
import { ContentSkeleton } from "./page-skeleton";
export default function CatalogDiscover() {
  const { data, isPending } = useCatalog();
  if (!data && isPending) return <ContentSkeleton kind="discover" heading={false} />;
  return <DiscoverExplorer catalog={data ?? unavailableCatalog} />;
}
