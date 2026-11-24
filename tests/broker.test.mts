import assert from "node:assert/strict";
import test from "node:test";
import { activeNavigation, brokerNavigation, brokerAssets, demoHoldings, searchBrokerAssets, valueHoldings } from "../app/design-preview/broker-data.mts";
test("navigation defaults to Home and never selects an item on asset detail", () => {
  assert.equal(brokerNavigation[0].href, "/design-preview");
  assert.equal(activeNavigation("/design-preview"), "home");
  assert.equal(activeNavigation("/design-preview/discover"), "discover");
  assert.equal(activeNavigation("/design-preview/portfolio"), "portfolio");
  assert.equal(activeNavigation("/design-preview/assets/apple"), null);
  assert.equal(brokerNavigation.find(item => item.id === "watchlist")?.href, null);
});
test("global search starts empty and matches xStock ticker, name and underlying", () => {
  assert.deepEqual(searchBrokerAssets("  "), []);
  for (const query of ["  AaPLx  ", "apple", "aapl"]) assert.equal(searchBrokerAssets(query)[0]?.id, "apple");
  assert.deepEqual(searchBrokerAssets("nonexistent"), []);
});
test("holdings sort by value and total the full collection without mutating it", () => {
  const original = structuredClone(demoHoldings);
  const result = valueHoldings(demoHoldings);
  assert.equal(result.total, 6020);
  assert.deepEqual(result.positions.map(position => position.value), [2520, 2100, 1400]);
  assert.deepEqual(demoHoldings, original);
});
test("empty holdings are zero; missing or invalid valuations stay unavailable", () => {
  assert.equal(valueHoldings([]).total, 0);
  assert.equal(valueHoldings([{ assetId: "missing", quantity: 1 }]).total, null);
  assert.equal(valueHoldings(demoHoldings, brokerAssets.map(asset => ({ ...asset, priceUsd: null }))).total, null);
  assert.equal(valueHoldings([{ assetId: "apple", quantity: NaN }]).total, null);
  assert.equal(valueHoldings([{ assetId: "apple", quantity: -1 }]).total, null);
});
test("invalid prices and overflowing individual or aggregate values stay unavailable", () => {
  const holdings = [{ assetId: "apple", quantity: 2 }];
  assert.equal(valueHoldings(holdings, [{ ...brokerAssets[0], priceUsd: -1 }]).total, null);
  assert.equal(valueHoldings(holdings, [{ ...brokerAssets[0], priceUsd: Number.MAX_VALUE }]).total, null);
  assert.equal(valueHoldings([{ assetId: "apple", quantity: 1 }, { assetId: "nvidia", quantity: 1 }], brokerAssets.map(asset => ({ ...asset, priceUsd: Number.MAX_VALUE }))).total, null);
  assert.equal(valueHoldings([{ assetId: "apple", quantity: 0 }]).total, 0);
});
