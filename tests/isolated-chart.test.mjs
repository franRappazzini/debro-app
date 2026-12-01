import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
const read = path => readFileSync(new URL(path, import.meta.url), "utf8");
test("authenticated chart adapter stays fail-closed and checks the local iframe origin and sender", () => {
  const source = read("../app/design-preview/tradingview-chart.tsx");
  assert.doesNotMatch(source, /tradingview-widget\.com|s3\.tradingview\.com/);
  assert.match(source, /NEXT_PUBLIC_ISOLATED_CHART_ORIGIN === localChartOrigin/);
  assert.match(source, /window\.location\.origin !== localAppOrigin/);
  assert.match(source, /event\.origin !== localChartOrigin/);
  assert.match(source, /event\.source !== frameRef\.current\?\.contentWindow/);
  assert.match(source, /event\.data\.id !== idRef\.current/);
  assert.match(source, /allow-scripts allow-same-origin/);
});
test("local chart host uses explicit configuration and a restrictive local CSP", () => {
  const chart = read("../chart-host/chart.js"), server = read("../scripts/serve-isolated-chart.mjs");
  assert.match(chart, /setAttribute\("interval", "1D"\)/);
  assert.match(chart, /setAttribute\("time-frame", "12M"\)/);
  assert.match(chart, /setAttribute\("chart-type", "candles"\)/);
  assert.match(chart, /params\.get\("compact"\) !== "1"/);
  assert.doesNotMatch(chart, /allow-symbol-change/);
  assert.match(server, /frame-ancestors http:\/\/127\.0\.0\.1:3199/);
  assert.doesNotMatch(server, /unsafe-inline|unsafe-eval|https:\/\/\*/);
  assert.match(server, /req\.headers\.cookie/);
});
