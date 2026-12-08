import assert from "node:assert/strict";
import test from "node:test";
import { verifiedAssets } from "../lib/market-data/verified-assets.mts";
import { chooseChart, verifiedChartMappings, verifiedCharts } from "../app/broker/chart-data.mts";

test("every verified asset has an exact audited chart mapping", () => {
  assert.equal(verifiedChartMappings.length, verifiedAssets.length);
  for (const asset of verifiedAssets) {
    const mapping = verifiedChartMappings.find(item => item.assetId === asset.assetId);
    assert.ok(mapping, asset.assetId);
    assert.equal(mapping.mint, asset.mint);
    assert.equal(mapping.underlyingIsin, asset.underlyingIsin);
    assert.ok(mapping.tokenChart || mapping.underlyingChart, asset.assetId);
  }
});

test("named coverage gaps resolve to verified token and underlying charts", () => {
  const expected: Record<string, [string, string]> = {
    amdx: ["KRAKEN:AMDXUSD", "NASDAQ:AMD"],
    amznx: ["KRAKEN:AMZNXUSD", "NASDAQ:AMZN"],
    "brk.bx": ["KRAKEN:BRKBXUSD", "NYSE:BRK.B"],
    kox: ["KRAKEN:KOXUSD", "NYSE:KO"],
  };
  for (const [assetId, [token, underlying]] of Object.entries(expected)) {
    const charts = verifiedCharts(verifiedAssets.find(asset => asset.assetId === assetId)!);
    assert.equal(charts.tokenChart?.symbol, token);
    assert.equal(charts.tokenChart?.kind, "token");
    assert.equal(charts.underlyingChart?.symbol, underlying);
    assert.equal(charts.underlyingChart?.kind, "underlying");
  }
});

test("only documented provider gaps lack a token chart and every asset keeps an underlying chart", () => {
  const withoutToken = verifiedChartMappings.filter(mapping => !mapping.tokenChart).map(mapping => mapping.assetId).sort();
  assert.deepEqual(withoutToken, ["max", "sheinx"]);
  for (const mapping of verifiedChartMappings) assert.ok(mapping.underlyingChart, mapping.assetId);
});

test("token symbols are exact Kraken spot pairs for the asset ticker", () => {
  for (const mapping of verifiedChartMappings) {
    if (!mapping.tokenChart) continue;
    const asset = verifiedAssets.find(item => item.assetId === mapping.assetId)!;
    const base = asset.symbol.toUpperCase().replace(/[^A-Z0-9]/g, "");
    assert.equal(mapping.tokenChart.symbol, `KRAKEN:${base}USD`);
    assert.equal(mapping.tokenChart.kind, "token");
    assert.ok(mapping.tokenChart.url.startsWith("https://www.tradingview.com/symbols/"));
    assert.ok(mapping.tokenChart.url.includes("?exchange=KRAKEN"));
  }
});

test("underlying symbols preserve the audited exchange and underlying ticker", () => {
  for (const mapping of verifiedChartMappings) {
    const asset = verifiedAssets.find(item => item.assetId === mapping.assetId)!;
    const chart = mapping.underlyingChart!;
    const [exchange, symbol] = chart.symbol.split(":");
    assert.ok(["NASDAQ", "NYSE", "AMEX", "HKEX"].includes(exchange), chart.symbol);
    assert.equal(symbol, asset.underlyingSymbol);
    assert.equal(chart.kind, "underlying");
    assert.ok(chart.url.startsWith("https://www.tradingview.com/symbols/"));
  }
});

test("verified lookup drops mappings when mint or ISIN identity changes", () => {
  const apple = verifiedAssets.find(asset => asset.assetId === "aaplx")!;
  assert.equal(verifiedCharts(apple).tokenChart?.symbol, "KRAKEN:AAPLXUSD");
  assert.equal(verifiedCharts({ ...apple, mint: "changed" }).tokenChart, null);
  assert.equal(verifiedCharts({ ...apple, underlyingIsin: "changed" }).underlyingChart, null);
  assert.deepEqual(verifiedCharts({ ...apple, mint: null }), { tokenChart: null, underlyingChart: null });
});

test("chart choice prefers the verified token by default and falls back honestly", () => {
  const apple = verifiedCharts(verifiedAssets.find(asset => asset.assetId === "aaplx")!);
  assert.equal(chooseChart(apple)?.kind, "token");
  assert.equal(chooseChart(apple, true)?.kind, "underlying");
  const mastercard = verifiedCharts(verifiedAssets.find(asset => asset.assetId === "max")!);
  assert.equal(mastercard.tokenChart, null);
  assert.equal(chooseChart(mastercard)?.symbol, "NYSE:MA");
  assert.equal(chooseChart({ tokenChart: null, underlyingChart: null }), null);
});
