import { requireIdentity } from "@/lib/auth/server";
import { getI18n } from "@/lib/i18n/index.mts";
import PortfolioTable from "@/app/design-preview/portfolio-table";
export default async function Portfolio() {
  await requireIdentity("/design-preview/portfolio");
  return <main id="main-content" tabIndex={-1} className="broker-main"><h1>{getI18n().t("broker.nav.portfolio")}</h1><PortfolioTable /></main>;
}
