import Link from "next/link";
import { getI18n } from "@/lib/i18n/index.mts";
export default function NotFound() {
  const { t } = getI18n();
  return <main id="main-content" tabIndex={-1} className="broker-main"><h1>{t("broker.asset.missing")}</h1><p className="broker-secondary">{t("broker.asset.missingDescription")}</p><Link className="broker-explore" href="/design-preview/discover">{t("broker.discover.link")} <span aria-hidden="true">→</span></Link></main>;
}
