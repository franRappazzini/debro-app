"use client";
import { getI18n } from "@/lib/i18n/index.mts";
import { Disclosure, SegmentedControl, StateMessage } from "@/components/ui";
import { chooseChart, type ChartPair } from "./chart-data.mts";
import TradingViewChart from "./tradingview-chart";
export default function ChartPanel({ details, source, onSourceChange }: { details: ChartPair; source: "token" | "underlying"; onSourceChange: (source: "token" | "underlying") => void }) {
  const { t } = getI18n();
  const chart = chooseChart(details, source === "underlying");
  // An embed load is not proof the provider rendered the symbol. Keep a verified
  // underlying switch reachable whenever the preferred token chart is in use.
  const alternative = chart?.kind === "token" && details.underlyingChart
    ? { chart: details.underlyingChart, onSelect: () => onSourceChange("underlying") } : undefined;
  return <section className="detail-chart">
    {details.tokenChart && details.underlyingChart && <SegmentedControl label={t("detail.chartSource")} value={source} onChange={onSourceChange} options={[{ value: "token", label: t("detail.xstock") }, { value: "underlying", label: t("detail.underlying") }]} />}
    {chart ? <><p className="detail-muted">{t(chart.kind === "token" ? "broker.chart.token" : "broker.chart.underlying")} · {chart.symbol}</p><TradingViewChart key={chart.symbol} chart={chart} alternative={alternative} /></> : <StateMessage kind="unavailable" title={t("detail.chartUnavailable")} description={t("broker.chart.noMapping")} />}
    <Disclosure label={t("detail.chartInfo")} className="detail-chartInfo">
      <p>{t("broker.chart.availability")}</p>
      <p>{t("detail.chartNote")}</p>
    </Disclosure>
  </section>;
}
