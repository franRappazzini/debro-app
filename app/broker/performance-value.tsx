"use client";
import FinancialText from "@/components/ui/FinancialText";
import { getI18n, type MessageKey } from "@/lib/i18n/index.mts";
import { performanceTone, performanceValue, type PerformanceMetricSummary, type PerformanceReason } from "@/lib/portfolio/performance.mts";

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

const reasonKeys = {
  "missing": "portfolio.performance.reasonMissing",
  "quantity-mismatch": "portfolio.performance.reasonQuantity",
  "unit-mismatch": "portfolio.performance.reasonUnit",
  "cost-basis": "portfolio.performance.reasonCostBasis",
  "inconsistent": "portfolio.performance.reasonInconsistent",
  "multiplier-stale": "portfolio.performance.reasonMultiplier",
  "after-sell": "portfolio.performance.reasonAfterSell",
  "holdings-unknown": "portfolio.performance.reasonHoldings",
} as const satisfies Record<PerformanceReason, MessageKey>;

/**
 * Compact per-metric explanation for a withheld row value. `<details>` keeps it
 * to one short line but remains reachable by keyboard and touch, unlike a
 * screen-reader-only or hover-only hint.
 */
export function PerformanceReasonHint({ reasons }: { reasons: readonly { label: string; reason: PerformanceReason }[] }) {
  const { t } = getI18n();
  if (reasons.length === 0) return null;
  return <details className="portfolio-performance__why">
    <summary>{t("portfolio.performance.why")}</summary>
    <ul className="portfolio-performance__why-list">
      {reasons.map(({ label, reason }) => <li key={`${label}:${reason}`}>
        <span className="portfolio-performance__why-label">{label}: </span>{t(reasonKeys[reason])}
      </li>)}
    </ul>
  </details>;
}

function coverageText(metric: PerformanceMetricSummary, kind: "realized" | "unrealized", i18n: ReturnType<typeof getI18n>) {
  const { t, plural } = i18n;
  const { value, known, expected, complete } = metric;
  if (kind === "realized") {
    return known > 0
      ? `${t("portfolio.performance.partialLabel")} · ${t("portfolio.performance.coverageUnknown")} (${known} ${t("portfolio.performance.coverageKnown")})`
      : `${t("portfolio.performance.unavailableShort")} · ${t("portfolio.performance.historyCoverageUnknown")}`;
  }
  if (expected === null) {
    return known > 0
      ? `${t("portfolio.performance.partialLabel")} · ${t("portfolio.performance.coverageUnknown")} (${known} ${t("portfolio.performance.coverageKnown")})`
      : `${t("portfolio.performance.unavailableShort")} · ${t("portfolio.performance.coverageUnknown")}`;
  }
  if (expected === 0) return complete ? t("portfolio.performance.noOpenHoldings") : t("portfolio.performance.noVerifiedHoldings");
  const population = `${known} ${t("portfolio.performance.coverageOf")} ${plural("portfolio.performance.holdingsCount", expected)}`;
  if (value === null) return `${t("portfolio.performance.unavailableShort")} · ${population}`;
  return complete ? population : `${t("portfolio.performance.partialLabel")} · ${population}`;
}

/** Coverage beside a summary amount: known count, demonstrable population and completeness. */
export function PerformanceCoverage({ metric, kind }: {
  metric: PerformanceMetricSummary;
  kind: "realized" | "unrealized";
}) {
  const i18n = getI18n();
  return <span className="portfolio-performance-summary__coverage">{coverageText(metric, kind, i18n)}</span>;
}
