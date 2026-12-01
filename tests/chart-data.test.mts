import assert from "node:assert/strict";
import test from "node:test";
import { brokerAssets } from "../app/design-preview/broker-data.mts";
import { chartOptions, chooseChart, instrumentDetails } from "../app/design-preview/chart-data.mts";
test("every fixture has issuer-sourced identifiers and explicit Mainnet mint references", () => {
  assert.equal(instrumentDetails.length, brokerAssets.length);
  for (const asset of brokerAssets) {
    const details = instrumentDetails.find(details => details.id === asset.id)!;
    assert.ok(details);
    assert.equal(details.issuerUrl, `https://assets.backed.fi/products/${asset.id}-xstock`);
    for (const isin of [details.tokenIsin, details.underlyingIsin]) if (isin) assert.match(isin, /^[A-Z]{2}[A-Z0-9]{9}\d$/);
    if (details.solanaMintMainnet) assert.match(details.solanaMintMainnet, /^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
    assert.equal(details.tradingHours, null);
    assert.equal(asset.change, null);
  }
});
test("chart selection prefers verified token markets and falls back explicitly", () => {
  const apple = instrumentDetails.find(details => details.id === "apple")!;
  assert.equal(chooseChart(apple)?.symbol, "KRAKEN:AAPLXUSD");
  assert.equal(chooseChart(apple, true)?.symbol, "NASDAQ:AAPL");
  const threeM = instrumentDetails.find(details => details.id === "3m")!;
  assert.equal(threeM.tokenChart, null);
  assert.equal(chooseChart(threeM)?.kind, "underlying");
  assert.equal(chooseChart({ tokenChart: null, underlyingChart: null }), null);
});
test("only explicit reviewed chart mappings can enter the widget", () => {
  for (const details of instrumentDetails) {
    const asset = brokerAssets.find(asset => asset.id === details.id)!;
    if (details.tokenChart) {
      assert.equal(details.tokenChart.kind, "token");
      assert.equal(details.tokenChart.symbol, `KRAKEN:${asset.ticker.toUpperCase()}USD`);
      assert.ok(details.tokenChart.url.startsWith("https://www.tradingview.com/symbols/"));
    }
    if (details.underlyingChart) {
      assert.equal(details.underlyingChart.kind, "underlying");
      assert.equal(details.underlyingChart.symbol, `${asset.exchange}:${asset.underlying}`);
    }
  }
});
test("Advanced Chart config keeps candlesticks and tools while hiding drawing tools only in compact layouts", () => {
  const config = chartOptions("KRAKEN:AAPLXUSD");
  assert.equal(config.theme, "light");
  assert.equal(config.style, "1");
  assert.equal(config.hide_side_toolbar, false);
  assert.equal(config.hide_top_toolbar, false);
  assert.equal(config.withdateranges, true);
  assert.equal(config.autosize, true);
  assert.equal(config.allow_symbol_change, false);
  assert.equal(config.interval, "D");
  assert.equal(chartOptions("KRAKEN:AAPLXUSD", "en", true).hide_side_toolbar, true);
  assert.equal(chartOptions("KRAKEN:AAPLXUSD", "en", true).hide_top_toolbar, false);
});
