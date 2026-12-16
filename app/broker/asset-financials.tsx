"use client";

import { financialsReasonKey } from "@/lib/edgar/snapshots/reason-view.mts";

import { useEffect, useId, useState, type MouseEvent, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import dynamic from "next/dynamic";
import { Button, Disclosure, FinancialTable, Icon, SegmentedControl, Skeleton, StateMessage, Tabs } from "@/components/ui";
import type { FinancialTableColumn } from "@/components/ui/FinancialTable";
import { getI18n } from "@/lib/i18n/index.mts";
import { fundamentalsOptions, type FundamentalsResponse } from "@/lib/data/fundamentals.mts";
import { archiveUrl } from "@/lib/edgar/snapshots/filings.mts";
import { filingFormKey, filterFilings, isFilingAmendment, pageFilings, type FilingFamily } from "@/lib/edgar/snapshots/filings-view.mts";
import { hasMode, isReported, metricUnit, periodAxis, periodAxisLabel, periodEnd, periodLabel, seriesFor, statementMetrics, type CompactFundamentals, type Mode, type SeriesPoint } from "@/lib/edgar/snapshots/view.mts";

const FinancialChart = dynamic(() => import("./financial-chart"), { ssr: false, loading: () => <Skeleton height="280px" /> });

type I18n = ReturnType<typeof getI18n>;
type T = I18n["t"];

const METRIC_LABELS = {
  revenue: "financials.metric.revenue",
  grossProfit: "financials.metric.grossProfit",
  operatingIncome: "financials.metric.operatingIncome",
  netIncome: "financials.metric.netIncome",
  consolidatedNetIncome: "financials.metric.consolidatedNetIncome",
  dilutedEps: "financials.metric.dilutedEps",
  dilutedShares: "financials.metric.dilutedShares",
  assets: "financials.metric.assets",
  liabilities: "financials.metric.liabilities",
  equity: "financials.metric.equity",
  currentAssets: "financials.metric.currentAssets",
  currentLiabilities: "financials.metric.currentLiabilities",
  sharesOutstanding: "financials.metric.sharesOutstanding",
  cash: "financials.metric.cash",
  operatingCashFlow: "financials.metric.operatingCashFlow",
  capexPpe: "financials.metric.capexPpe",
  capitalizedSoftware: "financials.metric.capitalizedSoftware",
  capitalizedIntangibles: "financials.metric.capitalizedIntangibles",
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
  income: { label: "financials.chart.income", metrics: statementMetrics.income, kind: "bar" as const },
  profitability: { label: "financials.chart.profitability", metrics: ["grossMargin", "operatingMargin", "netMargin", "fcfMargin", "revenueGrowth", "netIncomeGrowth", "roa", "roe", "currentRatio"], kind: "line" as const },
  cashFlow: { label: "financials.chart.cashFlow", metrics: statementMetrics.cashFlow, kind: "bar" as const },
  balance: { label: "financials.chart.balance", metrics: statementMetrics.balance, kind: "bar" as const },
} as const;
type Category = keyof typeof CHART_CATEGORIES;
type FilingFilter = "all" | FilingFamily;
const FILING_FILTERS: readonly FilingFilter[] = ["all", "annual", "quarterly", "current", "proxy"];
const FILING_FILTER_LABELS = {
  all: "filings.filter.all",
  annual: "filings.filter.annual",
  quarterly: "filings.filter.quarterly",
  current: "filings.filter.current",
  proxy: "filings.filter.proxy",
} as const;

function metricLabel(t: T, id: string): string {
  const key = (METRIC_LABELS as Record<string, Parameters<T>[0]>)[id];
  return key ? t(key) : id;
}

function filingFormLabel(t: T, form: string): string {
  const key = filingFormKey(form);
  const base = key ? t(key) : form;
  return isFilingAmendment(form) ? `${base} (${t("filings.amendment")})` : base;
}

function dateText(i18n: I18n, value: string | null): ReactNode {
  const date = value ? new Date(`${value.slice(0, 10)}T00:00:00Z`) : null;
  return date && !Number.isNaN(date.getTime()) ? i18n.date(date, { dateStyle: "medium" }) : value ?? "";
}

/** Mount the chart library only when the chart node actually exists and approaches the viewport. */
function useNearViewport(node: HTMLElement | null): boolean {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (visible || !node) return;
    if (typeof IntersectionObserver === "undefined") {
      const timer = setTimeout(() => setVisible(true), 0);
      return () => clearTimeout(timer);
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) { setVisible(true); observer.disconnect(); }
    }, { rootMargin: "200px" });
    observer.observe(node);
    return () => observer.disconnect();
  }, [node, visible]);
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

function StatementTable({ t, i18n, label, metrics, axis, series, unitFor, compact, mode, filings, cik }: {
  t: T;
  i18n: I18n;
  label: string;
  metrics: readonly string[];
  axis: readonly SeriesPoint[];
  series: Record<string, SeriesPoint[]>;
  unitFor: (id: string) => string;
  compact: CompactFundamentals;
  mode: Mode;
  filings: FundamentalsResponse["filings"];
  cik: string | null;
}) {
  const idPrefix = useId();
  const periods = [...axis].reverse();
  const columns: FinancialTableColumn<string>[] = [
    { key: "metric", header: t("financials.metricLabel"), rowHeader: true, render: (id) => <span className="detail-financials-metric">{metricLabel(t, id)} <span className="detail-muted">({unitFor(id)})</span></span> },
    ...periods.map((entry, index) => ({
      key: String(index), align: "right" as const,
      header: <span className="detail-financials-period">{periodLabel(entry.period)}<span className="detail-financials-period__end">{dateText(i18n, periodEnd(entry.period))}</span></span>,
      render: (id: string) => {
        const point = series[id]?.find((candidate) => candidate.period.end === entry.period.end) ?? null;
        const node = (compact[mode][id] ?? []).map((index) => compact.nodes[index]).find((candidate) => candidate?.period.end === entry.period.end);
        if (!isReported(point) && !node) return valueText(i18n, point, unitFor(id));
        const panelId = `${idPrefix}-${id}-${index}`;
        const title = `${metricLabel(t, id)} ${periodLabel(entry.period)}`;
        const spokenValue = isReported(point) ? String(valueText(i18n, point, point.unit)) : t("financials.notReported");
        const sources = node?.sources.map((sourceIndex) => compact.sources?.[sourceIndex]).filter(Boolean) ?? [];
        const close = (event: MouseEvent<HTMLButtonElement>) => event.currentTarget.closest<HTMLElement>("[popover]")?.hidePopover();
        const focusPanel = () => requestAnimationFrame(() => document.getElementById(panelId)?.querySelector<HTMLButtonElement>(".detail-financials__evidenceClose")?.focus());
        return (
          <>
            <button type="button" className="detail-financials-value" popoverTarget={panelId} aria-haspopup="dialog" aria-controls={panelId} aria-label={`${title}: ${spokenValue}. ${t("financials.viewEvidence")}`} onClick={focusPanel}>
              {valueText(i18n, point, unitFor(id))}
            </button>
            <div id={panelId} popover="auto" role="dialog" aria-label={`${title} — ${t("financials.evidenceTitle")}`} className="detail-financials__evidencePanel">
              <div className="detail-financials__evidenceHeader">
                <div><strong>{metricLabel(t, id)}</strong><span className="detail-muted">{periodLabel(entry.period)} · {dateText(i18n, periodEnd(entry.period))}</span></div>
                <button type="button" className="detail-financials__evidenceClose" aria-label={t("financials.closeEvidence")} onClick={close}><Icon name="close" size={16} /></button>
              </div>
              {isReported(point) && <p><span className="detail-muted">{t("financials.exactValue")}</span> <span className="detail-financials__exact">{String(point.value)} {point.unit}</span></p>}
              {node && <p><span className="detail-muted">{node.status === "derived" ? t("financials.derived") : node.status === "reported" ? t("financials.reported") : t("financials.notReported")}</span>{compact.formulas?.[node.formulaId] ? ` · ${compact.formulas[node.formulaId]}` : ""}</p>}
              <div className="detail-financials__sources">
                {sources.length ? sources.map((source, sourceIndex) => {
                  const accession = source.observation.accn;
                  const filing = filings?.data.find((item) => item.accession === accession);
                  let validUrl: string | null = null;
                  if (filing && cik) { try { const url = new URL(filing.documentUrl); const doc = url.pathname.split("/").at(-1) ?? ""; if (archiveUrl(cik, filing.accession, doc) === url.href) validUrl = url.href; } catch { /* Unavailable evidence remains text. */ } }
                  return <p key={sourceIndex}>{source.concept} · {accession ?? t("financials.evidenceUnavailable")}{validUrl ? <>{" · "}<a href={validUrl} target="_blank" rel="noopener noreferrer">{t("filings.open")} ↗</a></> : <> · {t("financials.filingUnavailable")}</>}</p>;
                }) : <p>{t("financials.evidenceUnavailable")}</p>}
              </div>
              {!!node?.inputs.length && <div className="detail-financials__operands"><span className="detail-muted">{t("financials.operands")}</span><ul>{node.inputs.map((inputIndex, operandIndex) => { const input = compact.nodes[inputIndex]; return <li key={operandIndex}>{input ? `${metricLabel(t, input.id)} (${periodLabel(input.period)} · ${input.value === null ? t("financials.notReported") : String(input.value)} ${input.unit})` : t("financials.evidenceUnavailable")}</li>; })}</ul></div>}
            </div>
          </>
        );
      },
    })),
  ];
  return <div className="detail-financials__tableWrap" role="region" aria-label={label} tabIndex={0}><FinancialTable label={label} columns={columns} rows={metrics} rowKey={(id) => id} className="detail-financials-table" /></div>;
}

export default function AssetFinancials({ assetId }: { assetId: string }) {
  const i18n = getI18n();
  const { t } = i18n;
  const query = useQuery(fundamentalsOptions(assetId));
  const [tab, setTab] = useState<"financials" | "filings">("financials");
  const [statementType, setStatementType] = useState<"income" | "balance" | "cashFlow" | "ratios">("income");
  const [mode, setMode] = useState<Mode>("annual");
  const [category, setCategory] = useState<Category>("income");
  const [metric, setMetric] = useState<string>("revenue");
  const [filingFilter, setFilingFilter] = useState<FilingFilter>("all");
  const [filingVisible, setFilingVisible] = useState(25);
  const [chartNode, setChartNode] = useState<HTMLDivElement | null>(null);
  const chartVisible = useNearViewport(chartNode);
  const retry = <Button variant="secondary" size="sm" loading={query.isFetching} onClick={() => { void query.refetch(); }}>{t("financials.retry")}</Button>;
  const surface = (children: ReactNode) => <div className="detail-financials">{children}</div>;

  if (query.isPending) return surface(<><StateMessage kind="loading" title={t("financials.loading")} /></>);
  if (query.isError) return surface(<><StateMessage kind="error" title={t("financials.error")} action={retry} /></>);

  const data = query.data;
  const registrant = data.issuer?.registrant;
  const cik = registrant && /^\d{10}$/.test(registrant.cik) ? registrant.cik : null;
  const identity = (
    <div className="detail-financials__identity">
      <h2>{registrant?.name ?? t("financials.companyUnavailable")}</h2>
      <p className="detail-muted">{[data.security?.ticker, data.security?.exchange, registrant?.cik ? `CIK ${registrant.cik}` : null, t("financials.source")].filter(Boolean).join(" · ")}</p>
    </div>
  );

  function financialsContent(response: FundamentalsResponse): ReactNode {
    if (response.status === "unsupported") return <StateMessage kind="info" title={t(financialsReasonKey(response))} />;
    if (response.status === "unavailable" || response.status === "ambiguous") return <StateMessage kind="unavailable" title={t(financialsReasonKey(response))} description={response.status === "ambiguous" ? t("financials.ambiguous") : undefined} action={retry} />;
    const compact = response.fundamentals?.data;
    if (!compact || response.status === "pending" || response.fundamentals?.status === "pending") return <StateMessage kind="info" title={t(financialsReasonKey(response))} action={retry} />;
    const available = MODES.filter((candidate) => hasMode(compact, candidate));
    if (available.length === 0) return <StateMessage kind="empty" title={t("financials.empty")} action={retry} />;
    const activeMode = available.includes(mode) ? mode : available[0];
    const series = seriesFor(compact, activeMode);
    const axis = periodAxis(series, Object.values(statementMetrics).flat());
    if (axis.length === 0) return <StateMessage kind="empty" title={t("financials.empty")} action={retry} />;
    const unitFor = (id: string) => series[id]?.find((point) => isReported(point))?.unit ?? metricUnit(compact, id);
    const latest = (id: string) => {
      const points = series[id] ?? [];
      return points.find((point) => point.period.end === latestPeriod?.period.end) ?? null;
    };
    const latestPeriod = axis.at(-1);
    const evidenced = (ids: readonly string[]) => ids.filter((id) => series[id]?.some(isReported));
    const overviewIds = evidenced(["revenue", "netIncome", "netMargin", "dilutedEps"]);
    const incomeMetrics = evidenced(statementMetrics.income);
    const balanceMetrics = evidenced(statementMetrics.balance);
    const cashFlowMetrics = evidenced(statementMetrics.cashFlow);
    const ratioMetrics = evidenced(statementMetrics.ratios);
    const chartCategories = (Object.keys(CHART_CATEGORIES) as Category[]).filter((candidate) => evidenced(CHART_CATEGORIES[candidate].metrics).length);
    const activeCategory = chartCategories.includes(category) ? category : chartCategories[0];
    const chartMetrics: readonly string[] = activeCategory ? evidenced(CHART_CATEGORIES[activeCategory].metrics) : [];
    const activeMetric = chartMetrics.length ? (chartMetrics.includes(metric) ? metric : chartMetrics[0]) : null;
    const statementCategories = (Object.keys(statementMetrics) as (keyof typeof statementMetrics)[]).filter((candidate) => evidenced(statementMetrics[candidate]).length);
    const activeStatement = statementCategories.includes(statementType) ? statementType : statementCategories[0];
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
      ? <StatementTable key={`${activeStatement}-${activeMode}`} t={t} i18n={i18n} label={label} metrics={metrics} axis={periodAxis(series, metrics)} series={series} unitFor={unitFor} compact={compact} mode={activeMode} filings={response.filings} cik={cik} />
      : <StateMessage kind="empty" title={t("financials.statement.empty")} />;
    const stale = response.status === "stale" || response.fundamentals?.status === "stale";

    return (
      <>
        {stale && <StateMessage kind="stale" title={t("financials.stale")} action={retry} />}
        <section className="detail-financials__summary" aria-label={t("financials.keyMetrics")}>
          <div className="detail-financials__summaryHeader">
            <h3>{t("financials.keyMetrics")}</h3>
            <SegmentedControl
              className="detail-financials__periodControl"
              label={t("financials.mode")}
              value={activeMode}
              onChange={setMode}
              options={MODES.map((candidate) => ({ value: candidate, label: t(MODE_LABELS[candidate]), disabled: !available.includes(candidate) }))}
            />
          </div>
          {overviewIds.length > 0 && <dl className="detail-financials__overview">
            {overviewIds.map((id) => (
              <div key={id}>
                <dt>{metricLabel(t, id)}</dt>
                <dd>{valueText(i18n, latest(id), unitFor(id))}</dd>
              </div>
            ))}
          </dl>}
          {(latestPeriod || retrieved) && <p className="detail-muted">
            {[latestPeriod && `${t("financials.asOf")} ${periodLabel(latestPeriod.period)}`, retrieved && `${t("financials.retrieved")} ${retrieved}`].filter(Boolean).join(" · ")}
          </p>}
        </section>

        <section className="detail-financials__chartSection" aria-label={t("financials.chart.title")}>
          <h3>{t("financials.chart.title")}</h3>
          <SegmentedControl
            className="detail-financials__chartCategories"
            label={t("financials.chart.category")}
            value={activeCategory}
            onChange={(value) => { setCategory(value); setMetric(CHART_CATEGORIES[value].metrics[0]); }}
            options={(Object.keys(CHART_CATEGORIES) as Category[]).map((value) => ({ value, label: t(CHART_CATEGORIES[value].label), disabled: !chartCategories.includes(value) }))}
          />
          {activeMetric && (
            <label className="detail-financials__metricControl">
              <span className="detail-muted">{t("financials.chart.metric")}</span>
              <span className="detail-financials__metricField">
                <span aria-hidden="true" className="detail-financials__metricValue">{metricLabel(t, activeMetric)}</span>
                <select value={activeMetric} onChange={(event) => setMetric(event.currentTarget.value)}>
                  {chartMetrics.map((id) => <option key={id} value={id}>{metricLabel(t, id)}</option>)}
                </select>
              </span>
            </label>
          )}
          {activeMetric && chartPoints.length ? (
            <div ref={setChartNode} className="detail-financials__chartMount">
              {chartVisible ? <FinancialChart points={chartPoints} unit={unitFor(activeMetric)} kind={CHART_CATEGORIES[activeCategory].kind} locale={i18n.locale} label={`${metricLabel(t, activeMetric)} — ${t("financials.chart.title")}`} /> : <Skeleton height="280px" />}
            </div>
          ) : (
            <StateMessage kind="empty" title={t("financials.chart.empty")} />
          )}
          {activeMetric && (
            <Disclosure label={t("financials.chart.viewValues")}>
              <StatementTable key={`${activeMetric}-${activeMode}`} t={t} i18n={i18n} label={metricLabel(t, activeMetric)} metrics={[activeMetric]} axis={series[activeMetric] ?? []} series={series} unitFor={unitFor} compact={compact} mode={activeMode} filings={response.filings} cik={cik} />
            </Disclosure>
          )}
        </section>

        <SegmentedControl
          label={t("financials.statement.selector")}
          value={activeStatement}
          onChange={setStatementType}
          options={(["income", "balance", "cashFlow", "ratios"] as const).map((value) => ({ value, label: t({ income: "financials.statement.income", balance: "financials.statement.balance", cashFlow: "financials.statement.cashFlow", ratios: "financials.statement.ratios" }[value] as Parameters<T>[0]), disabled: !statementCategories.includes(value) }))}
        />
        {activeStatement === "balance" && <p className="detail-muted">{t("financials.definition.balance")}</p>}
        {statement(t(({ income: "financials.statement.income", balance: "financials.statement.balance", cashFlow: "financials.statement.cashFlow", ratios: "financials.statement.ratios" } as const)[activeStatement]), ({ income: incomeMetrics, balance: balanceMetrics, cashFlow: cashFlowMetrics, ratios: ratioMetrics })[activeStatement])}

        <Disclosure label={t("financials.definitions")}>
          <p>{t("financials.definition.fcf")}</p>
          <p>{t("financials.definition.margins")}</p>
          <p>{t("financials.definition.growth")}</p>
          <p>{t("financials.definition.returns")}</p>
        </Disclosure>
      </>
    );
  }

  function filingsContent(response: FundamentalsResponse, verifiedCik: string | null): ReactNode {
    const filings = response.filings;
    const pending = <StateMessage kind="info" title={t("filings.pending")} action={retry} />;
    const unavailable = <StateMessage kind="unavailable" title={t("filings.unavailable")} action={retry} />;
    if (!filings) return response.status === "pending" ? pending : unavailable;
    if (filings.status === "pending") return pending;
    if (filings.status === "unavailable") return unavailable;
    const rows = filings.data ?? [];
    const index = verifiedCik ? <a className="detail-link" href={`https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=${verifiedCik}&type=10-K&dateb=&owner=include&count=40`} target="_blank" rel="noopener noreferrer">{t("filings.secIndex")} ↗</a> : null;
    const note = <p className="detail-muted">{t("filings.note")}</p>;
    const freshness = filings.checkedAt ? <p className="detail-muted">{t("filings.checked")} {dateText(i18n, filings.checkedAt)}</p> : null;
    const stale = filings.status === "stale" ? <StateMessage kind="stale" title={t("filings.stale")} action={retry} /> : null;
    const heading = <h3 className="ds-visually-hidden">{t("filings.title")}</h3>;
    if (!rows.length) return <>{heading}{stale}<StateMessage kind="empty" title={t("filings.none")} />{index}{note}{freshness}</>;
    const filtered = filterFilings(rows, filingFilter);
    const shown = pageFilings(filtered, filingVisible);
    const noDate = <span className="detail-muted"><span aria-hidden="true">—</span><span className="ds-visually-hidden">{t("filings.noReportDate")}</span></span>;
    const columns: FinancialTableColumn<(typeof rows)[number]>[] = [
      { key: "form", header: t("filings.column.filing"), rowHeader: true, render: (filing) => <>{filing.form}{filingFormKey(filing.form) && <span className="detail-muted"> {filingFormLabel(t, filing.form)}</span>}</> },
      { key: "filed", header: t("filings.column.filed"), render: (filing) => dateText(i18n, filing.filingDate) },
      { key: "period", header: t("filings.column.reportDate"), render: (filing) => filing.reportDate ? dateText(i18n, filing.reportDate) : noDate },
      { key: "document", header: t("filings.column.document"), align: "right", render: (filing) => <a href={filing.documentUrl} aria-label={`${t("filings.open")} ${filingFormLabel(t, filing.form)} ${filing.filingDate}`} target="_blank" rel="noopener noreferrer">{t("filings.open")} ↗</a> },
    ];
    return (
      <>
        {heading}
        {stale}
        <div className="detail-financials__controls">
          <SegmentedControl
            label={t("filings.filter")}
            value={filingFilter}
            onChange={(value) => { setFilingFilter(value); setFilingVisible(25); }}
            options={FILING_FILTERS.map((value) => ({ value, label: t(FILING_FILTER_LABELS[value]) }))}
          />
        </div>
        {shown.length ? (
          <div className="detail-financials__tableWrap" role="region" aria-label={t("filings.title")} tabIndex={0}>
            <FinancialTable label={t("filings.title")} columns={columns} rows={shown} rowKey={(filing) => filing.accession} className="detail-financials-table" />
          </div>
        ) : (
          <>
            <StateMessage kind="empty" title={t("filings.empty")} />
            <Button variant="secondary" size="sm" onClick={() => setFilingFilter("all")}>{t("filings.clearFilter")}</Button>
          </>
        )}
        {filtered.length > shown.length && (
          <Button variant="secondary" size="sm" onClick={() => setFilingVisible((value) => value + 25)}>{t("filings.loadMore")}</Button>
        )}
        {index}
        {note}
        {freshness}
      </>
    );
  }

  return surface(
    <>
      {identity}
      <Tabs
        className="detail-financials__tabs"
        label={t("financials.researchTabs")}
        value={tab}
        onChange={setTab}
        options={[
          { value: "financials", label: t("financials.tab.financials"), content: financialsContent(data) },
          { value: "filings", label: t("financials.tab.filings"), content: filingsContent(data, cik) },
        ]}
      />
    </>,
  );
}
