import { getI18n } from "@/lib/i18n/index.mts";

export function DemoMarketIcon() {
  return <span className="broker-demoIcon" aria-hidden="true"><span /></span>;
}

export default function DemoMarketIdentity() {
  const { t } = getI18n();
  return <span className="broker-identity"><DemoMarketIcon /><span>
    <strong>{t("demo.name")}</strong>
    <span className="broker-secondary broker-assetName">dSTOCK · {t("demo.network")}</span>
  </span></span>;
}
