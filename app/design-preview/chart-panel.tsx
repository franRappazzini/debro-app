"use client";
import { useState } from "react";
import { getI18n } from "@/lib/i18n/index.mts";
import { chooseChart, type InstrumentDetails } from "./chart-data.mts";
import TradingViewChart from "./tradingview-chart";
export default function ChartPanel({ details }: { details: Pick<InstrumentDetails, "tokenChart" | "underlyingChart"> }) {
  const { t } = getI18n();
  const [underlying, setUnderlying] = useState(false);
  const chart = chooseChart(details, underlying);
  return <section className="broker-chartPanel" aria-labelledby="chart-title">
    <div className="broker-chartHeading"><h2 id="chart-title">{t("broker.chart.title")}</h2>{details.tokenChart && details.underlyingChart && <button onClick={() => setUnderlying(!underlying)}>{t(underlying ? "broker.chart.tokenSwitch" : "broker.chart.underlyingSwitch")}</button>}</div>
    <p className="broker-chartScope">{chart ? <>{t(chart.kind === "token" ? "broker.chart.token" : "broker.chart.underlying")} · <strong>{chart.symbol}</strong></> : t("broker.chart.noMapping")}</p>
    {chart && <TradingViewChart key={chart.symbol} chart={chart} />}
    <p className="broker-secondary broker-chartNote">{t("broker.chart.separate")}</p>
  </section>;
}
