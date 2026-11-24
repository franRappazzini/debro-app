import { getI18n } from "@/lib/i18n/index.mts";
import { demoHoldings } from "../broker-data.mts";
import HoldingsSummary from "../holdings-summary";
export default function Portfolio() {
  const { t } = getI18n();
  return <main id="main-content" tabIndex={-1} className="broker-main"><h1>{t("broker.nav.portfolio")}</h1><p className="broker-secondary">{t("broker.nextSlice")}</p><HoldingsSummary holdings={demoHoldings} /></main>;
}
