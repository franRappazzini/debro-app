"use client";

import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { useQuery } from "@tanstack/react-query";
import dynamic from "next/dynamic";
import { Button, Disclosure, FinancialTable, SegmentedControl, Skeleton, StateMessage, Surface } from "@/components/ui";
import type { FinancialTableColumn } from "@/components/ui/FinancialTable";
import { getI18n } from "@/lib/i18n/index.mts";
import { fundamentalsOptions } from "@/lib/data/fundamentals.mts";
import { hasMode, isReported, metricUnit, periodAxis, periodAxisLabel, periodEnd, periodLabel, seriesFor, statementMetrics, type Mode, type SeriesPoint } from "@/lib/edgar/snapshots/view.mts";

const FinancialChart = dynamic(() => import("./financial-chart"), { ssr: false, loading: () => <Skeleton height="280px" /> });

type I18n = ReturnType<typeof getI18n>;
type T = I18n["t"];

const METRIC_LABELS = {
  revenue: "financials.metric.revenue",
  grossProfit: "financials.metric.grossProfit",
  operatingIncome: "financials.metric.operatingIncome",
  netIncome: "financials.metric.netIncome",
  dilutedEps: "financials.metric.dilutedEps",
  assets: "financials.metric.assets",
  liabilities: "financials.metric.liabilities",
  equity: "financials.metric.equity",
  cash: "financials.metric.cash",
  operatingCashFlow: "financials.metric.operatingCashFlow",
  capexPpe: "financials.metric.capexPpe",
  fcfPpe: "financials.metric.fcfPpe",
  grossMargin: "financials.metric.grossMargin",
  operatingMargin: "financials.metric.operatingMargin",
  netMargin: "financials.metric.netMargin",
  fcfMargin: "financials.metric.fcfMargin",
  currentRatio: "financials.metric.currentRatio",
  revenueGrowth: "financials.metric.revenueGrowth",
  netIncomeGrowth: "financials.metric.netIncomeGrowth",
  roa: "financials.metric.roa",
  roe: "financials.metric.roe",
} as const satisfies Record<string, Parameters<T>[0]>;

const MODES: readonly Mode[] = ["annual", "quarterly", "ttm"];
const MODE_LABELS = { annual: "financials.mode.annual", quarterly: "financials.mode.quarterly", ttm: "financials.mode.ttm" } as const;
const CHART_CATEGORIES = {
  income: { label: "financials.chart.income", metrics: ["revenue", "grossProfit", "operatingIncome", "netIncome"], kind: "bar" as const },
  profitability: { label: "financials.chart.profitability", metrics: ["grossMargin", "operatingMargin", "netMargin", "fcfMargin", "revenueGrowth", "netIncomeGrowth", "roa", "roe", "currentRatio"], kind: "line" as const },
  cashFlow: { label: "financials.chart.cashFlow", metrics: ["operatingCashFlow", "capexPpe", "fcfPpe"], kind: "bar" as const },
  balance: { label: "financials.chart.balance", metrics: ["assets", "liabilities", "equity", "cash"], kind: "bar" as const },
} as const;
type Category = keyof typeof CHART_CATEGORIES;

function metricLabel(t: T, id: string): string {
  const key = (METRIC_LABELS as Record<string, Parameters<T>[0]>)[id];
  return key ? t(key) : id;
}

/** Mount the chart library only when the chart section approaches the viewport. */
function useNearViewport(ref: RefObject<HTMLElement | null>): boolean {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (visible) return;
    const element = ref.current;
    if (!element) return;
    if (typeof IntersectionObserver === "undefined") {
      const timer = setTimeout(() => setVisible(true), 0);
      return () => clearTimeout(timer);
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) { setVisible(true); observer.disconnect(); }
    }, { rootMargin: "200px" });
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref, visible]);
  return visible;
}

function valueText(i18n: I18n, point: SeriesPoint | null, unit?: string): ReactNode {
  if (!point || !isReported(point)) {
    return <span className="detail-muted"><span aria-hidden="true">—</span><span className="ds-visually-hidden">{i18n.t("financials.notReported")}</span></span>;
  }
  const value = point.value;
  const resolved = point.unit ?? unit ?? "USD";
  if (resolved === "percent") return `${i18n.number(value, { maximumFractionDigits: 1 })}%`;
  if (resolved === "ratio") return i18n.number(value, { maximumFractionDigits: 2 });
  if (resolved === "USD/shares") return i18n.number(value, { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (resolved === "shares") return i18n.number(value, { notation: "compact", maximumFractionDigits: 1 });
  return i18n.number(value, { style: "currency", currency: "USD", notation: "compact", maximumFractionDigits: 2 });
}

function StatementTable({ t, i18n, label, metrics, axis, series, unitFor }: {
  t: T;
  i18n: I18n;
  label: string;
  metrics: readonly string[];
  axis: readonly SeriesPoint[];
  series: Record<string, SeriesPoint[]>;
  unitFor: (id: string) => string;
}) {
  const rows = axis.map((_, index) => index).reverse();
  const columns: FinancialTableColumn<number>[] = [
    {
      key: "period",
      header: t("financials.period"),
      rowHeader: true,
      render: (index) => {
        const period = axis[index].period;
        const end = periodEnd(period);
        const date = end ? new Date(`${end}T00:00:00Z`) : null;
        const dateLabel = date && !Number.isNaN(date.getTime()) ? i18n.date(date, { dateStyle: "medium" }) : null;
        return (
          <span className="detail-financials-period">
            {periodLabel(period)}
            {dateLabel && <span className="detail-financials-period__end">{dateLabel}</span>}
          </span>
        );
      },
    },
    ...metrics.map((id) => ({
      key: id,
      header: metricLabel(t, id),
      align: "right" as const,
      render: (index: number) => {
        const point = series[id]?.find((candidate) => candidate.period.end === axis[index].period.end) ?? null;
        return valueText(i18n, point, unitFor(id));
      },
    })),
  ];
  return <div className="detail-financials__tableWrap"><FinancialTable label={label} columns={columns} rows={rows} rowKey={(index) => String(index)} className="detail-financials-table" /></div>;
}

export default function AssetFinancials({ assetId }: { assetId: string }) {
  const i18n = getI18n();
  const { t } = i18n;
  const query = useQuery(fundamentalsOptions(assetId));
  const [mode, setMode] = useState<Mode>("annual");
  const [category, setCategory] = useState<Category>("income");
  const [metric, setMetric] = useState<string>("revenue");
  const chartRef = useRef<HTMLDivElement>(null);
  const chartVisible = useNearViewport(chartRef);
  const retry = <Button variant="secondary" size="sm" loading={query.isFetching} onClick={() => { void query.refetch(); }}>{t("financials.retry")}</Button>;
  const surface = (children: ReactNode) => <Surface padding="md" className="detail-financials">{children}</Surface>;

  const heading = <h2>{t("financials.title")}</h2>;
  if (query.isPending) return surface(<>{heading}<StateMessage kind="loading" title={t("financials.loading")} /></>);
  if (query.isError) return surface(<>{heading}<StateMessage kind="error" title={t("financials.error")} action={retry} /></>);

  const data = query.data;
  const registrant = data.issuer?.registrant;
  const identity = (
    <div className="detail-financials__identity">
      <p>{registrant?.name ?? t("financials.companyUnavailable")}{data.security?.ticker ? ` · ${data.security.ticker}` : ""}</p>
      <p className="detail-muted">{[data.security?.exchange, registrant?.cik ? `CIK ${registrant.cik}` : null, t("financials.source")].filter(Boolean).join(" · ")}</p>
    </div>
  );

  if (data.status === "unsupported") return surface(<>{heading}{identity}<StateMessage kind="info" title={t("financials.unsupported")} /></>);
  if (data.status === "unavailable" || data.status === "ambiguous") return surface(<>{heading}{identity}<StateMessage kind="unavailable" title={t("financials.unavailable")} description={data.status === "ambiguous" ? t("financials.ambiguous") : undefined} action={retry} /></>);

  const compact = data.fundamentals?.data;
  if (!compact || data.status === "pending" || data.fundamentals?.status === "pending") {
    return surface(<>{heading}{identity}<StateMessage kind="info" title={t("financials.pending")} action={retry} /></>);
  }

  const available = MODES.filter((candidate) => hasMode(compact, candidate));
  if (available.length === 0) return surface(<>{heading}{identity}<StateMessage kind="empty" title={t("financials.empty")} action={retry} /></>);
  const activeMode = available.includes(mode) ? mode : available[0];
  const series = seriesFor(compact, activeMode);
  const axis = periodAxis(series, statementMetrics.income);
  if (axis.length === 0) return surface(<>{heading}{identity}<StateMessage kind="empty" title={t("financials.empty")} action={retry} /></>);
  const unitFor = (id: string) => series[id]?.find((point) => isReported(point))?.unit ?? metricUnit(compact, id);
  const latest = (id: string) => {
    const points = series[id] ?? [];
    return [...points].reverse().find(isReported) ?? points.at(-1) ?? null;
  };
  const latestPeriod = axis.at(-1);
  const evidenced = (ids: readonly string[]) => ids.filter((id) => series[id]?.some(isReported));
  const overviewIds = evidenced(["revenue", "netIncome", "netMargin", "dilutedEps"]);
  const incomeMetrics = evidenced(statementMetrics.income);
  const balanceMetrics = evidenced(statementMetrics.balance);
  const cashFlowMetrics = evidenced(statementMetrics.cashFlow);
  const ratioMetrics = evidenced(statementMetrics.ratios);

  const chartMetrics: readonly string[] = evidenced(CHART_CATEGORIES[category].metrics);
  const activeMetric = chartMetrics.length ? (chartMetrics.includes(metric) ? metric : chartMetrics[0]) : null;
  const chartPoints = activeMetric ? (series[activeMetric] ?? []).map((point) => ({
    label: periodAxisLabel(point.period, (end) => {
      const date = end ? new Date(`${end}T00:00:00Z`) : null;
      return date && !Number.isNaN(date.getTime()) ? i18n.date(date, { month: "short", year: "numeric" }) : end;
    }),
    value: isReported(point) ? point.value : null,
  })) : [];
  const fetched = compact.fetchedAt ? new Date(compact.fetchedAt) : null;
  const retrieved = fetched && !Number.isNaN(fetched.getTime()) ? i18n.date(fetched, { dateStyle: "medium" }) : null;
  const statement = (label: string, metrics: readonly string[]) => metrics.length
    ? <StatementTable t={t} i18n={i18n} label={label} metrics={metrics} axis={axis} series={series} unitFor={unitFor} />
    : <StateMessage kind="empty" title={t("financials.statement.empty")} />;
  const stale = data.status === "stale" || data.fundamentals?.status === "stale";
  const filings = (data.filings?.data ?? []).filter((filing) => /^(?:10-K|10-Q)(?:\/A)?$/.test(filing.form)).slice(0, 3);
  const cik = registrant && /^\d{10}$/.test(registrant.cik) ? registrant.cik : null;

  return surface(
    <>
      {heading}
      {identity}
      {stale && <StateMessage kind="stale" title={t("financials.stale")} action={retry} />}
      <div className="detail-financials__controls">
        <SegmentedControl
          label={t("financials.mode")}
          value={activeMode}
          onChange={setMode}
          options={MODES.map((candidate) => ({ value: candidate, label: t(MODE_LABELS[candidate]), disabled: !available.includes(candidate) }))}
        />
      </div>
      <div className="detail-financials__overview">
        {overviewIds.map((id) => (
          <div key={id}>
            <span>{metricLabel(t, id)}</span>
            <strong>{valueText(i18n, latest(id), unitFor(id))}</strong>
          </div>
        ))}
      </div>
      <p className="detail-muted">{latestPeriod ? `${t("financials.asOf")} ${periodLabel(latestPeriod.period)} · ` : ""}{t("financials.freshness")}{retrieved ? ` · ${t("financials.retrieved")} ${retrieved}` : ""}</p>

      <section className="detail-financials__chartSection" aria-label={t("financials.chart.title")}>
        <h3>{t("financials.chart.title")}</h3>
        <SegmentedControl
          label={t("financials.chart.category")}
          value={category}
          onChange={(value) => { setCategory(value); setMetric(CHART_CATEGORIES[value].metrics[0]); }}
          options={(Object.keys(CHART_CATEGORIES) as Category[]).map((value) => ({ value, label: t(CHART_CATEGORIES[value].label) }))}
        />
        {activeMetric && (
          <SegmentedControl
            label={t("financials.chart.metric")}
            value={activeMetric}
            onChange={setMetric}
            options={chartMetrics.map((id) => ({ value: id, label: metricLabel(t, id) }))}
          />
        )}
        {activeMetric && chartPoints.length ? (
          <div ref={chartRef} className="detail-financials__chartMount">
            {chartVisible ? <FinancialChart points={chartPoints} unit={unitFor(activeMetric)} kind={CHART_CATEGORIES[category].kind} locale={i18n.locale} label={`${metricLabel(t, activeMetric)} — ${t("financials.chart.title")}`} /> : <Skeleton height="280px" />}
          </div>
        ) : (
          <StateMessage kind="empty" title={t("financials.chart.empty")} />
        )}
        {activeMetric && (
          <Disclosure label={t("financials.chart.viewValues")}>
            <StatementTable t={t} i18n={i18n} label={metricLabel(t, activeMetric)} metrics={[activeMetric]} axis={series[activeMetric] ?? []} series={series} unitFor={unitFor} />
          </Disclosure>
        )}
      </section>

      <Disclosure label={t("financials.statement.income")}>
        {statement(t("financials.statement.income"), incomeMetrics)}
      </Disclosure>
      <Disclosure label={t("financials.statement.balance")}>
        <p className="detail-muted">{t("financials.definition.balance")}</p>
        {statement(t("financials.statement.balance"), balanceMetrics)}
      </Disclosure>
      <Disclosure label={t("financials.statement.cashFlow")}>
        {statement(t("financials.statement.cashFlow"), cashFlowMetrics)}
      </Disclosure>
      <Disclosure label={t("financials.statement.ratios")}>
        {statement(t("financials.statement.ratios"), ratioMetrics)}
      </Disclosure>

      <Disclosure label={t("financials.definitions")}>
        <p>{t("financials.definition.fcf")}</p>
        <p>{t("financials.definition.margins")}</p>
        <p>{t("financials.definition.growth")}</p>
        <p>{t("financials.definition.returns")}</p>
      </Disclosure>

      <Disclosure label={t("financials.sourceFilings")}>
        {filings.length ? (
          <ul className="detail-financials__filings">
            {filings.map((filing) => (
              <li key={filing.accession}>
                <a href={filing.documentUrl} target="_blank" rel="noopener noreferrer">{filing.form} · {i18n.date(new Date(`${filing.filingDate}T00:00:00Z`), { dateStyle: "medium" })}</a>
              </li>
            ))}
          </ul>
        ) : <p className="detail-muted">{t("financials.filingsUnavailable")}</p>}
        {cik && <a className="detail-link" href={`https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=${cik}&type=10-K&dateb=&owner=include&count=40`} target="_blank" rel="noopener noreferrer">{t("financials.secIndex")} ↗</a>}
      </Disclosure>
    </>,
  );
}
