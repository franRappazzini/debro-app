"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { getI18n } from "@/lib/i18n/index.mts";
import { chartOptions, type ChartReference } from "./chart-data.mts";
import { Button, Skeleton } from "@/components/ui";

// TradingView's bootstrap runs in this authenticated document with page
// privileges. That third-party script risk is a deferred security review
// before live trading; this component does not claim to isolate it.
export default function TradingViewChart({ chart }: { chart: ChartReference }) {
  const { t, locale } = useMemo(() => getI18n(), []);
  const host = useRef<HTMLDivElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [compact, setCompact] = useState(() => typeof window !== "undefined" && window.innerWidth < 600);
  const [status, setStatus] = useState<"loading" | "embedded" | "error">("loading");
  useEffect(() => {
    const container = host.current;
    if (!container) return;
    const update = () => { if (container.clientWidth > 0) setCompact(container.clientWidth < 600); };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(container);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const container = host.current;
    if (!container) return;
    setStatus("loading");
    let disposed = false;
    let frame: HTMLIFrameElement | null = null;
    const widget = document.createElement("div");
    widget.className = "tradingview-widget-container__widget";
    widget.style.cssText = "height:calc(100% - 32px);width:100%";
    const copyright = document.createElement("div");
    copyright.className = "tradingview-widget-copyright";
    const link = document.createElement("a");
    link.href = chart.url;
    link.target = "_blank";
    link.rel = "noopener nofollow";
    link.textContent = `${chart.symbol} ${t("broker.chart.attribution")}`;
    copyright.append(link);
    const script = document.createElement("script");
    script.src = "https://s3.tradingview.com/external-embedding/embed-widget-advanced-chart.js";
    script.async = true;
    script.textContent = JSON.stringify(chartOptions(chart.symbol, locale, compact));
    function fail() {
      if (disposed) return;
      observer.disconnect();
      window.clearTimeout(timeout);
      frame?.removeEventListener("load", loaded);
      container?.replaceChildren();
      setStatus("error");
    }
    function loaded() {
      if (disposed) return;
      window.clearTimeout(timeout);
      // An iframe load confirms the embed only, never price/data availability.
      setStatus("embedded");
    }
    const observer = new MutationObserver(() => {
      const next = container.querySelector("iframe");
      if (next && next !== frame) {
        frame = next;
        frame.title = `${t("broker.chart.frame")}: ${chart.symbol}`;
        frame.addEventListener("load", loaded, { once: true });
      }
    });
    const timeout = window.setTimeout(fail, 20000);
    script.addEventListener("error", fail);
    observer.observe(container, { childList: true, subtree: true });
    container.replaceChildren(widget, copyright, script);
    return () => {
      disposed = true;
      observer.disconnect();
      window.clearTimeout(timeout);
      frame?.removeEventListener("load", loaded);
      script.removeEventListener("error", fail);
      container.replaceChildren();
    };
  }, [attempt, chart.symbol, chart.url, compact, locale, t]);
  return <>
    <div className="broker-chartFrame" aria-busy={status === "loading"}>
      <div ref={host} className="tradingview-widget-container broker-widgetHost" />
      {status === "loading" && <div className="broker-chartState" role="status"><Skeleton width="100%" height="100%" /><p>{t("broker.chart.loading")}</p></div>}
      {status === "error" && <div className="broker-chartState" role="status"><p>{t("broker.chart.error")}</p><Button variant="secondary" size="sm" onClick={() => { setStatus("loading"); setAttempt(attempt + 1); }}>{t("broker.retry")}</Button></div>}
    </div>
    <a className="broker-chartLink" href={chart.url} target="_blank" rel="noopener nofollow">{t("broker.chart.link")} <span aria-hidden="true">↗</span></a>
  </>;
}
