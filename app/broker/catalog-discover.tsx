"use client";
import DiscoverExplorer from "./discover-explorer";
import DiscoverLoading from "./discover-loading";
import { useCatalog, unavailableCatalog } from "./catalog-query";

export default function CatalogDiscover() {
  const { data, isPending } = useCatalog();
  if (!data && isPending) return <DiscoverLoading />;
  return <DiscoverExplorer catalog={data ?? unavailableCatalog} />;
}
