import detailFixtures from "./instrument-details.json" with { type: "json" };
export type ChartReference = { symbol: string; url: string; kind: "token" | "underlying"; description: string };
export type InstrumentDetails = {
  id: string; issuerUrl: string; reviewedOn: string; tokenIsin: string | null; underlyingIsin: string | null;
  solanaMintMainnet: string | null; tradingHours: string | null;
  tokenChart: ChartReference | null; underlyingChart: ChartReference | null;
};
// Reviewed issuer identifiers and TradingView-resolved symbols, not runtime API data.
export const instrumentDetails = detailFixtures as readonly InstrumentDetails[];
export function chooseChart(details: Pick<InstrumentDetails, "tokenChart" | "underlyingChart">, preferUnderlying = false) {
  return preferUnderlying ? details.underlyingChart ?? details.tokenChart : details.tokenChart ?? details.underlyingChart;
}
export function chartOptions(symbol: string, locale = "en", hideDrawingTools = false) {
  return {
    autosize: true, symbol, interval: "D", timezone: "Etc/UTC", theme: "light", style: "1", locale,
    allow_symbol_change: false, hide_side_toolbar: hideDrawingTools, hide_top_toolbar: false,
    hide_legend: false, hide_volume: false, withdateranges: true, save_image: true,
    calendar: false, details: false, hotlist: false, backgroundColor: "#ffffff",
    gridColor: "rgba(46, 46, 46, 0.06)", support_host: "https://www.tradingview.com",
  } as const;
}
