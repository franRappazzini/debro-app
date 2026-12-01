"use client";
import { getI18n } from "@/lib/i18n/index.mts";
import { SegmentedControl, StateMessage } from "@/components/ui";
import { chooseChart, type InstrumentDetails } from "./chart-data.mts";
import TradingViewChart from "./tradingview-chart";
export default function ChartPanel({ details, source, onSourceChange }: { details: Pick<InstrumentDetails, "tokenChart" | "underlyingChart">; source: "token" | "underlying"; onSourceChange: (source: "token" | "underlying") => void }) {
  const { t } = getI18n();
  const chart = chooseChart(details, source === "underlying");
  return <section className="detail-chart">
    {details.tokenChart && details.underlyingChart && <SegmentedControl label={t("detail.chartSource")} value={source} onChange={onSourceChange} options={[{ value: "token", label: t("detail.xstock") }, { value: "underlying", label: t("detail.underlying") }]} />}
    {chart ? <><p className="detail-muted">{t(chart.kind === "token" ? "broker.chart.token" : "broker.chart.underlying")} · {chart.symbol}</p><TradingViewChart key={chart.symbol} chart={chart} /></> : <StateMessage kind="unavailable" title={t("detail.chartUnavailable")} />}
    <p className="detail-muted">{t("detail.chartNote")}</p>
  </section>;
}
