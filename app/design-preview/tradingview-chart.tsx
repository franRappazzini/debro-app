"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button, Skeleton, StateMessage } from "@/components/ui";
import { getI18n } from "@/lib/i18n/index.mts";
import type { ChartReference } from "./chart-data.mts";

// Only the isolated, local prototype is approved for testing. A deployed chart
// origin must not be enabled until cookie and origin protections are reviewed.
const localChartOrigin = "http://localhost:4201";
const localAppOrigin = "http://127.0.0.1:3199";
const enabled = process.env.NEXT_PUBLIC_ISOLATED_CHART_ORIGIN === localChartOrigin;

export default function TradingViewChart({ chart }: { chart: ChartReference }) {
  const { t } = useMemo(() => getI18n(), []);
  const host = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const symbolRef = useRef(chart.symbol);
  const compactRef = useRef(false);
  const idRef = useRef("");
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<"unavailable" | "loading" | "registered" | "error">(enabled ? "loading" : "unavailable");
  useEffect(() => {
    symbolRef.current = chart.symbol;
    frameRef.current?.contentWindow?.postMessage({ type: "chart-config", id: idRef.current, symbol: chart.symbol, compact: compactRef.current }, localChartOrigin);
  }, [chart.symbol]);
  useEffect(() => {
    const container = host.current;
    if (!enabled || !container) return;
    if (window.location.origin !== localAppOrigin) { const timer = window.setTimeout(() => setStatus("unavailable"), 0); return () => clearTimeout(timer); }
    let timeout = 0;
    let compact: boolean | null = null;
    function sendConfig() {
      frameRef.current?.contentWindow?.postMessage({ type: "chart-config", id: idRef.current, symbol: symbolRef.current, compact: compactRef.current }, localChartOrigin);
    }
    function onMessage(event: MessageEvent) {
      if (event.origin !== localChartOrigin || event.source !== frameRef.current?.contentWindow || !event.data || event.data.id !== idRef.current) return;
      if (event.data.type === "chart-registered") { clearTimeout(timeout); sendConfig(); setStatus("registered"); }
      if (event.data.type === "chart-error") { clearTimeout(timeout); setStatus("error"); }
    }
    function mount(isCompact: boolean) {
      if (!container || compact === isCompact) return;
      compact = isCompact; compactRef.current = isCompact;
      if (frameRef.current) { sendConfig(); return; }
      clearTimeout(timeout); idRef.current = crypto.randomUUID(); setStatus("loading");
      const url = new URL("/", localChartOrigin);
      url.search = new URLSearchParams({ id: idRef.current, symbol: symbolRef.current, theme: "light", locale: "en", compact: isCompact ? "1" : "0" }).toString();
      const frame = document.createElement("iframe"); frameRef.current = frame;
      frame.title = t("broker.chart.frame");
      frame.setAttribute("sandbox", "allow-scripts allow-same-origin");
      frame.referrerPolicy = "no-referrer";
      frame.src = url.toString(); frame.className = "broker-widgetHost";
      frame.addEventListener("error", () => setStatus("error"), { once: true });
      container.replaceChildren(frame);
      timeout = window.setTimeout(() => setStatus("error"), 20000);
    }
    window.addEventListener("message", onMessage);
    const observer = new ResizeObserver(() => mount(container.clientWidth < 600));
    observer.observe(container); mount(container.clientWidth < 600);
    return () => { observer.disconnect(); window.removeEventListener("message", onMessage); clearTimeout(timeout); container.replaceChildren(); frameRef.current = null; };
  }, [attempt, t]);
  if (status === "unavailable") return <><StateMessage kind="unavailable" title={t("detail.chartUnavailable")} /><a className="broker-chartLink" href={chart.url} target="_blank" rel="noopener nofollow">{t("broker.chart.link")} ↗</a></>;
  return <><div className="broker-chartFrame" aria-busy={status === "loading"}><div ref={host} className="broker-widgetHost" />
    {status === "loading" && <div className="broker-chartState" role="status"><Skeleton width="100%" height="100%" /><p>{t("broker.chart.loading")}</p></div>}
    {status === "error" && <div className="broker-chartState" role="status"><p>{t("broker.chart.error")}</p><Button variant="secondary" size="sm" onClick={() => { setStatus("loading"); setAttempt(value => value + 1); }}>{t("broker.retry")}</Button></div>}
  </div><a className="broker-chartLink" href={chart.url} target="_blank" rel="noopener nofollow">{t("broker.chart.link")} ↗</a></>;
}
