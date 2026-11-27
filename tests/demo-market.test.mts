import assert from "node:assert/strict";
import test from "node:test";
import { demoMarketPath, matchesDemoMarket } from "../app/design-preview/demo-market.mts";
import { demoPriceSeries, demoRanges } from "../app/debro-direct/demo-price-data.mts";

test("global search can find the featured asset independently of the xStocks catalog", () => {
  assert.equal(demoMarketPath, "/assets/debro-demo");
  for (const query of ["DeBro Demo", "  dsTOCK ", "Solana Devnet", "dUSDC"]) assert.equal(matchesDemoMarket(query), true);
  for (const query of ["", "AAPLx", "SPYx"]) assert.equal(matchesDemoMarket(query), false);
});

test("sample chart ranges use distinct fixed datasets with a shared endpoint", () => {
  assert.deepEqual(demoRanges, ["1D", "1W", "1M", "3M", "1Y"]);
  const day = 86_400_000;
  let previousDuration = 0;
  const end = demoPriceSeries["1D"].at(-1);
  for (const range of demoRanges) {
    const series = demoPriceSeries[range];
    const duration = series.at(-1)!.time - series[0].time;
    assert.ok(duration > previousDuration && duration % day === 0, range);
    assert.deepEqual(series.at(-1), end, range);
    assert.ok(series.every(({ price }, index) => price > 9 && price < 11 &&
      (index === 0 || series[index - 1].time < series[index].time)), range);
    assert.ok(new Set(series.map(point => point.price)).size > 1, range);
    previousDuration = duration;
  }
});
