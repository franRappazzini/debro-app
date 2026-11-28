import { requireIdentity } from "@/lib/auth/server";
import { redirect } from "next/navigation";
import { brokerDestination } from "@/lib/auth/navigation.mts";
import Link from "next/link";
import { getI18n } from "@/lib/i18n/index.mts";
import HoldingsSummary from "@/app/design-preview/holdings-summary";
import DemoAssets from "@/app/design-preview/demo-assets";
export default async function Home({ searchParams }: PageProps<"/">) {
  const params = await searchParams;
  const callback = new URLSearchParams();
  for (const key of ["privy_oauth_code", "privy_oauth_state", "privy_oauth_provider"]) {
    if (typeof params[key] === "string" && params[key]) callback.set(key, params[key]);
  }
  if (callback.size) {
    callback.set("next", brokerDestination(params.next));
    redirect(`/login?${callback}`);
  }
  await requireIdentity("/");
  const { t } = getI18n();
  return <main id="main-content" tabIndex={-1} className="broker-main broker-home"><h1>{t("broker.home.title")}</h1><HoldingsSummary /><DemoAssets variant="compact" /><Link className="broker-explore" href="/discover">{t("broker.discover.link")} <span aria-hidden="true">→</span></Link></main>;
}
