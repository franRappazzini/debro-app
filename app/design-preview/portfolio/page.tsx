import { getI18n } from "@/lib/i18n/index.mts";
import PortfolioTable from "../portfolio-table";
export default function Portfolio() {
  return <main id="main-content" tabIndex={-1} className="broker-main"><h1>{getI18n().t("broker.nav.portfolio")}</h1><PortfolioTable /></main>;
}
