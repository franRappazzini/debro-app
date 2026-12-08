import detailFixtures from "./instrument-details.json" with { type: "json" };
import verifiedFixtures from "./verified-chart-mappings.json" with { type: "json" };
export type ChartReference = { symbol: string; url: string; kind: "token" | "underlying"; description: string };
export type InstrumentDetails = {
  id: string; issuerUrl: string; reviewedOn: string; tokenIsin: string | null; underlyingIsin: string | null;
  solanaMintMainnet: string | null; tradingHours: string | null;
  tokenChart: ChartReference | null; underlyingChart: ChartReference | null;
};
export type ChartPair = Pick<InstrumentDetails, "tokenChart" | "underlyingChart">;
export type VerifiedChartMapping = ChartPair & { assetId: string; mint: string; underlyingIsin: string | null };
// Legacy Devnet demo fixtures. Mainnet research uses the verified registry audit below.
export const instrumentDetails = detailFixtures as readonly InstrumentDetails[];
// Full Mainnet registry audit. Identity is re-checked at lookup so a changed mint or ISIN drops the chart.
const verifiedChartFixtures = verifiedFixtures as {
  reviewedOn: string; provider: string; assets: readonly VerifiedChartMapping[];
};
export const verifiedChartMappings = verifiedChartFixtures.assets;
export function verifiedCharts(asset: { assetId: string; mint: string | null; underlyingIsin: string | null }): ChartPair {
  if (!asset.mint) return { tokenChart: null, underlyingChart: null };
  const mapping = verifiedChartMappings.find(item =>
    item.assetId === asset.assetId && item.mint === asset.mint && item.underlyingIsin === asset.underlyingIsin);
  return { tokenChart: mapping?.tokenChart ?? null, underlyingChart: mapping?.underlyingChart ?? null };
}
export function chooseChart(details: ChartPair, preferUnderlying = false) {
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
