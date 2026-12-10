import { getI18n } from "@/lib/i18n/index.mts";
import type { MarketChange } from "@/lib/portfolio/view.mts";
import FinancialChange from "./financial-change";

/**
 * Render a 24h market change. Missing values stay a muted em dash. The figure
 * is always labelled for assistive technology, and a separate-basis,
 * aggregate or stale observation is identified as such by the same tooltip.
 */
export default function MarketChangeValue({ change, className }: { change: MarketChange | null | undefined; className?: string }) {
  const { t } = getI18n();
  if (!change) return (
    <span className={["market-change", className].filter(Boolean).join(" ")} title={t("market.changeUnavailable")}>
      <FinancialChange value={null} />
      <span className="ds-visually-hidden"> {t("market.changeUnavailable")}</span>
    </span>
  );
  const note = [
    change.reference ? t("market.referenceChange") : t("market.change"),
    change.aggregate ? t("market.rwaAggregate") : null,
    change.stale ? t("market.stale") : null,
  ].filter(Boolean).join(" · ");
  return (
    <span className={["market-change", className].filter(Boolean).join(" ")} title={note}>
      <FinancialChange value={change.value} />
      <span className="ds-visually-hidden"> {note}</span>
    </span>
  );
}
