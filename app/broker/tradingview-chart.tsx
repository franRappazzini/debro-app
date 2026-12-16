"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { getI18n } from "@/lib/i18n/index.mts";
import { chartOptions, type ChartReference } from "./chart-data.mts";
import { Button, Skeleton } from "@/components/ui";

type Alternative = { chart: ChartReference; onSelect: () => void };

export default function TradingViewChart({ chart, alternative }: { chart: ChartReference; alternative?: Alternative }) {
  const { t, locale } = useMemo(() => getI18n(), []);
  const host = useRef<HTMLDivElement>(null);
  const wrapper = useRef<HTMLIFrameElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [compact, setCompact] = useState(false);
  useEffect(() => {
    const container = host.current;
    if (!container) return;
    const update = () => { if (container.clientWidth > 0) setCompact(container.clientWidth < 600); };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(container);
    return () => observer.disconnect();
  }, []);
  const origin = "https://www.tradingview-widget.com";
  // The wrapper is local, inert HTML. Only the pinned cross-origin document executes scripts.
  // Its own origin is required for TradingView storage. Neither frame allows top navigation.
  const source = `${origin}/embed-widget/advanced-chart/?locale=${encodeURIComponent(locale)}#${encodeURIComponent(
    JSON.stringify(chartOptions(chart.symbol, locale, compact)),
  )}`;
  const chartDocument = `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; script-src 'none'; style-src 'unsafe-inline'; frame-src ${origin}">
<style>html,body,iframe{width:100%;height:100%;margin:0;overflow:hidden}iframe{display:block;border:0}</style>
<iframe src="${source}" title="TradingView interactive chart" sandbox="allow-scripts allow-same-origin" referrerpolicy="no-referrer"></iframe>`;
  const frameKey = `${source}&attempt=${attempt}`;
  // An embed mount only proves the wrapper loaded. TradingView renders and reports
  // symbol availability inside its own cross-origin document, so the UI never
  // presents this signal as successful chart data.
  const [mounted, setMounted] = useState<string>();
  const [timedOut, setTimedOut] = useState<string>();
  const frameStatus = mounted === frameKey ? "embedded" : timedOut === frameKey ? "error" : "loading";
  useEffect(() => {
    if (frameStatus !== "loading") return;
    const initialFrame = wrapper.current?.contentDocument;
    const ready = initialFrame?.URL === "about:srcdoc" && initialFrame.readyState === "complete";
    const timeout = window.setTimeout(() => ready ? setMounted(frameKey) : setTimedOut(frameKey), ready ? 0 : 20_000);
    return () => window.clearTimeout(timeout);
  }, [frameKey, frameStatus]);
  return <>
    <div className="broker-chartFrame" aria-busy={frameStatus === "loading"}>
      <div ref={host} className="broker-widgetHost">
        <iframe key={frameKey} ref={wrapper} srcDoc={chartDocument} sandbox="allow-scripts allow-same-origin" referrerPolicy="no-referrer"
          allow="camera 'none'; microphone 'none'; geolocation 'none'; payment 'none'; clipboard-write 'none'"
          title={`${t("broker.chart.frame")}: ${chart.symbol}`} onLoad={() => setMounted(frameKey)} />
      </div>
      {frameStatus === "loading" && <div className="broker-chartState" role="status"><Skeleton width="100%" height="100%" /><p>{t("broker.chart.loading")}</p></div>}
      {frameStatus === "error" && <div className="broker-chartState" role="status"><p>{t("broker.chart.error")}</p>
        <div className="broker-chartActions">
          <Button variant="secondary" size="sm" onClick={() => setAttempt(value => value + 1)}>{t("broker.retry")}</Button>
          {alternative && <Button variant="secondary" size="sm" onClick={alternative.onSelect}>{t("broker.chart.useUnderlying")}</Button>}
        </div>
      </div>}
    </div>
    <a className="broker-chartLink" href={chart.url} target="_blank" rel="noopener noreferrer nofollow">{t("broker.chart.link")} <span aria-hidden="true">↗</span></a>
  </>;
}
