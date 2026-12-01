/* Local isolation prototype: this file runs on a distinct, unauthenticated origin. */
(() => {
  window.__chartCspViolations = [];
  document.addEventListener("securitypolicyviolation", event => { window.__chartCspViolations.push({ directive: event.violatedDirective, blocked: event.blockedURI }); });
  const params = new URLSearchParams(location.search);
  const parentOrigin = "http://127.0.0.1:3199";
  const id = params.get("id") || "";
  const symbol = params.get("symbol") || "";
  if (!/^[A-Za-z0-9._-]+:[A-Za-z0-9._-]+$/.test(symbol) || !/^[a-f0-9-]{36}$/.test(id)) return;
  const report = type => parent.postMessage({ type, id }, parentOrigin);
  const widget = document.createElement("tv-advanced-chart");
  // Attribute names are the component's documented kebab-case attributes; the
  // element reflects them to camelCase properties (timeFrame, showDrawingToolbar).
  widget.setAttribute("symbol", symbol);
  widget.setAttribute("interval", "1D");
  widget.setAttribute("time-frame", "12M");
  widget.setAttribute("chart-type", "candles");
  widget.setAttribute("theme", params.get("theme") === "dark" ? "dark" : "light");
  widget.setAttribute("show-date-ranges", "");
  if (params.get("compact") !== "1") widget.setAttribute("show-drawing-toolbar", "");
  document.getElementById("chart").append(widget);
  window.addEventListener("message", event => {
    const data = event.data;
    if (event.origin !== parentOrigin || event.source !== parent || !data || data.type !== "chart-config" || data.id !== id || typeof data.symbol !== "string" || !/^[A-Za-z0-9._-]+:[A-Za-z0-9._-]+$/.test(data.symbol) || typeof data.compact !== "boolean") return;
    widget.setAttribute("symbol", data.symbol);
    widget.toggleAttribute("show-drawing-toolbar", !data.compact);
    parent.postMessage({ type: "chart-configured", id, symbol: data.symbol }, parentOrigin);
  });
  const script = document.createElement("script");
  script.type = "module";
  script.src = "https://widgets.tradingview-widget.com/w/en/tv-advanced-chart.js";
  script.onerror = () => report("chart-error");
  const timeout = setTimeout(() => report("chart-error"), 15000);
  customElements.whenDefined("tv-advanced-chart").then(() => { clearTimeout(timeout); report("chart-registered"); });
  document.head.append(script);
})();
