"use client";

import { useState } from "react";
import { getI18n } from "@/lib/i18n/index.mts";
import { demoPriceSeries, demoRanges, type DemoRange } from "./demo-price-data.mts";

export default function DemoPriceChart() {
  const { t, number, locale } = getI18n();
  const [range, setRange] = useState<DemoRange>("1M");
  const series = demoPriceSeries[range];
  const values = series.map(point => point.price);
  const low = Math.floor((Math.min(...values) - 0.04) * 20) / 20;
  const step = Math.ceil((Math.max(...values) + 0.04 - low) * 5) / 20;
  const high = low + 4 * step;
  const line = series.map((point, index) =>
    `${index === 0 ? "M" : "L"} ${index * 10} ${((high - point.price) / (high - low) * 240).toFixed(2)}`
  ).join(" ");
  const ticks = [0, 1, 2, 3, 4];
  const timeFormat: Intl.DateTimeFormatOptions = range === "1D"
    ? { hour: "numeric", hour12: false }
    : { month: "short", ...(range === "1Y" ? { year: "2-digit" } : { day: "numeric" }) };
  const timeLabel = new Intl.DateTimeFormat(locale, { ...timeFormat, timeZone: "UTC" });

  return <section className="direct-card direct-chart broker-chartPanel" aria-labelledby="demo-chart-title">
    <header className="direct-chartHeader">
      <div><h2 id="demo-chart-title">{t("broker.chart.title")}</h2><p className="broker-secondary">{t("demo.chartNote")}</p></div>
      <div className="direct-ranges" role="group" aria-label={t("demo.chartRange")}>
        {demoRanges.map(option => <button key={option} type="button" aria-pressed={range === option}
          onClick={() => setRange(option)}>{option}</button>)}
      </div>
    </header>
    <div className="direct-chartUnit broker-secondary">dUSDC</div>
    <div className="direct-chartPlot" role="img" aria-label={`${t("demo.chartNote")} · ${range} · ${number(Math.min(...values), { maximumFractionDigits: 2 })}–${number(Math.max(...values), { maximumFractionDigits: 2 })} dUSDC`}>
      <svg viewBox="0 0 720 240" preserveAspectRatio="none" aria-hidden="true">
        {ticks.map(tick => <path key={tick} className="direct-chartGrid" d={`M 0 ${tick * 60} H 720 M ${tick * 180} 0 V 240`} />)}
        <path className="direct-chartArea" d={`${line} L 720 240 H 0 Z`} />
        <path className="direct-chartLine" d={line} />
      </svg>
      <div className="direct-chartPrices" aria-hidden="true">{ticks.map(tick => <span key={tick}>{number(high - tick * step, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>)}</div>
      <div className="direct-chartTimes" aria-hidden="true">{[0, 18, 36, 54, 72].map(index => <span key={index}>{timeLabel.format(series[index].time)}</span>)}</div>
      {range === "1D" && <span className="direct-chartZone broker-secondary">UTC</span>}
    </div>
  </section>;
}
