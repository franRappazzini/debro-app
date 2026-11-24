import { getCatalog } from "@/lib/xstocks/server";
import DiscoverExplorer from "./discover-explorer";
export default async function CatalogDiscover() { return <DiscoverExplorer catalog={await getCatalog()} />; }
