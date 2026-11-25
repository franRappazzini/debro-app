import { requireIdentity } from "@/lib/auth/server";
import PageSkeleton from "../page-skeleton";
import { Suspense } from "react";
import { getI18n } from "@/lib/i18n/index.mts";
import CatalogDiscover from "../catalog-discover";
import { ContentSkeleton } from "../page-skeleton";
export default function Discover() {
  return <Suspense fallback={<PageSkeleton kind="discover" />}><ProtectedDiscover /></Suspense>;
}
async function ProtectedDiscover() {
  await requireIdentity("/design-preview/discover");
  const { t } = getI18n();
  return <main id="main-content" tabIndex={-1} className="broker-main"><h1>{t("broker.nav.discover")}</h1><Suspense fallback={<ContentSkeleton kind="discover" heading={false} />}><CatalogDiscover /></Suspense></main>;
}
