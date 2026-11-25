import { requireIdentity } from "@/lib/auth/server";
import Link from "next/link";
import { getI18n } from "@/lib/i18n/index.mts";
import { demoHoldings } from "./broker-data.mts";
import HoldingsSummary from "./holdings-summary";
export default async function Home() {
  await requireIdentity("/design-preview");
  const { t } = getI18n();
  return <main id="main-content" tabIndex={-1} className="broker-main broker-home"><h1>{t("broker.home.title")}</h1><HoldingsSummary holdings={demoHoldings} /><Link className="broker-explore" href="/design-preview/discover">{t("broker.discover.link")} <span aria-hidden="true">→</span></Link></main>;
}
