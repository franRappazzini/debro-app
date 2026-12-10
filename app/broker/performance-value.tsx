"use client";
import FinancialText from "@/components/ui/FinancialText";
import { getI18n } from "@/lib/i18n/index.mts";
import { performanceTone, performanceValue } from "@/lib/portfolio/performance.mts";

function usdOptions(value: string): Intl.NumberFormatOptions {
  const magnitude = Math.abs(Number(value));
  return { style: "currency", currency: "USD", ...(magnitude > 0 && magnitude < 1 ? { maximumSignificantDigits: 4 } : { maximumFractionDigits: 2 }) };
}

/** Signed USD P&L with colour and a non-colour sign. Missing evidence is never zero. */
export function PerformanceValue({ value, label, className }: { value: string | null; label?: string; className?: string }) {
  const { t, decimal } = getI18n();
  if (value === null) {
    return <span className="portfolio-muted">
      <span aria-hidden="true">—</span>
      <span className="ds-visually-hidden">{label ? `${label}: ` : ""}{t("portfolio.performance.unavailable")}</span>
    </span>;
  }
  const exact = performanceValue(value)!;
  return <FinancialText tone={performanceTone(value)} trendLabel={label} className={className}>
    {decimal(exact, { ...usdOptions(exact), signDisplay: "exceptZero" })}
  </FinancialText>;
}

/** Provider average buy price, shown only when its basis was reconciled. */
export function AverageBuyValue({ value, className, labelled = true }: { value: string | null; className?: string; labelled?: boolean }) {
  const { t, decimal } = getI18n();
  if (value === null) return null;
  const exact = performanceValue(value)!;
  return <span className={className}>
    {labelled ? <span className="ds-visually-hidden">{t("portfolio.performance.averageBuy")}: </span> : null}
    {decimal(exact, usdOptions(exact))}
  </span>;
}
