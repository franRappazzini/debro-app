import { getI18n } from "@/lib/i18n/index.mts";
export default function HoldingsValue({ total }: { total: number | null }) {
  const { t, currency } = getI18n();
  return <section className="broker-balance" aria-label={t("broker.total")}><p>{t("broker.total")}</p><strong>{total === null ? t("broker.unavailable") : currency(total)}</strong><span className="broker-secondary">{t("broker.portfolio.estimated")}</span></section>;
}
