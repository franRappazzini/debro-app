import { requireIdentity } from "@/lib/auth/server";
import { getI18n } from "@/lib/i18n/index.mts";
import CatalogDiscover from "@/app/broker/catalog-discover";
import VerifiedLayout from "@/app/broker/verified-layout";
import { Suspense } from "react";
import AuthStatus from "@/app/auth/status";
import { brokerDestination } from "@/lib/auth/navigation.mts";

export default function Discover(props: PageProps<"/discover">) {
  return <Suspense fallback={<AuthStatus />}><DiscoverEntry {...props} /></Suspense>;
}

async function DiscoverEntry(props: PageProps<"/discover">) {
  const params = await props.searchParams;
  const query = new URLSearchParams();
  for (const key of ["q", "category", "sort", "direction", "page"] as const) {
    const value = params[key];
    if (typeof value === "string") query.set(key, value);
  }
  const destination = brokerDestination(`/discover${query.size ? `?${query.toString()}` : ""}`);
  await requireIdentity(destination);
  const { t } = getI18n();
  return <VerifiedLayout destination={destination}><main id="main-content" tabIndex={-1} className="broker-main discover-page">
      <h1 className="discover-heading">{t("broker.nav.discover")}</h1>
      <CatalogDiscover />
    </main></VerifiedLayout>;
}
