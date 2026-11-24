import { Suspense } from "react";
import { getI18n } from "@/lib/i18n/index.mts";
import DiscoverExplorer from "../discover-explorer";
import TableSkeleton from "../table-skeleton";
export default function Discover() {
  const { t } = getI18n();
  return <main id="main-content" tabIndex={-1} className="broker-main"><h1>{t("broker.nav.discover")}</h1><Suspense fallback={<TableSkeleton />}><DiscoverExplorer /></Suspense></main>;
}
