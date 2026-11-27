"use client";
import DiscoverExplorer from "./discover-explorer";
import { useCatalog, unavailableCatalog } from "./catalog-query";
export default function CatalogDiscover() {
  const { data, isPending } = useCatalog();
  return <DiscoverExplorer catalog={data ?? unavailableCatalog} loading={!data && isPending} />;
}
