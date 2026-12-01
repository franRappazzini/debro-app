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
