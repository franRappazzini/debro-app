import assert from "node:assert/strict";
import test from "node:test";
import { brokerAssets, demoHoldings, valueHoldings } from "../app/broker/broker-data.mts";
import { discoverQuery, pageSize, readDiscoverState, selectDiscoverPage, sortFinancialRows, toggleSort, type SortKey } from "../app/broker/table-data.mts";
const initial = readDiscoverState(new URLSearchParams());
test("Discover defaults to ticker A–Z, 25 rows and all 30 assets", () => {
  const result = selectDiscoverPage(initial);
  assert.equal(pageSize, 25);
  assert.equal(result.rows.length, 25);
  assert.equal(result.total, 30);
  assert.equal(result.pages, 2);
  const tickers = result.rows.map(row => row.asset.ticker);
  assert.deepEqual(tickers, [...tickers].sort(new Intl.Collator("en", { numeric: true, sensitivity: "base" }).compare));
  const last = selectDiscoverPage({ ...initial, page: 2 });
  assert.equal(last.rows.length, 5);
  assert.equal(new Set([...result.rows, ...last.rows].map(row => row.asset.id)).size, 30);
});
test("filters and search apply to the complete dataset before pagination", () => {
  const lastAsset = selectDiscoverPage({ ...initial, page: 2 }).rows.at(-1)!.asset;
  assert.equal(selectDiscoverPage({ ...initial, query: lastAsset.ticker }).rows[0]?.asset.id, lastAsset.id);
  assert.equal(selectDiscoverPage({ ...initial, category: "etf" }).total, 2);
  assert.equal(selectDiscoverPage({ ...initial, category: "stock" }).total, 28);
  assert.equal(selectDiscoverPage({ ...initial, query: " apple ", category: "stock" }).total, 1);
  assert.equal(selectDiscoverPage({ ...initial, query: "AAPL", category: "etf" }).total, 0);
  assert.equal(selectDiscoverPage({ ...initial, query: "not present", page: 2 }).page, 1);
});
test("all column sort directions are deterministic and preserve source rows", () => {
  const rows = valueHoldings(demoHoldings).positions.map(position => ({ asset: position.asset!, quantity: position.quantity, value: position.value }));
  const original = structuredClone(rows);
  for (const key of ["asset", "type", "market", "price", "change", "quantity", "value"] as SortKey[]) {
    const ascending = { key, direction: "ascending" } as const;
    assert.deepEqual(toggleSort(ascending, key), { key, direction: "descending" });
    assert.equal(sortFinancialRows(rows, ascending).length, rows.length);
  }
  assert.deepEqual(sortFinancialRows(rows, { key: "quantity", direction: "ascending" }).map(row => row.quantity), [4, 12, 15]);
  assert.deepEqual(sortFinancialRows(rows, { key: "value", direction: "descending" }).map(row => row.value), [2520, 2100, 1400]);
  assert.deepEqual(rows, original);
});
test("sorting occurs before slicing pages and unknown comparator values remain last", () => {
  const collator = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
  const ascending = selectDiscoverPage({ ...initial, sort: { key: "asset", direction: "ascending" } });
  const last = selectDiscoverPage({ ...initial, page: 2, sort: { key: "asset", direction: "ascending" } });
  assert.ok(collator.compare(ascending.rows.at(-1)!.asset.ticker, last.rows[0].asset.ticker) <= 0);
  // The generic comparator still keeps unknown values last in either direction.
  const fixtures = [brokerAssets[0], { ...brokerAssets[1], priceUsd: null }].map(asset => ({ asset }));
  for (const direction of ["ascending", "descending"] as const) assert.equal(sortFinancialRows(fixtures, { key: "price", direction }).at(-1)?.asset.priceUsd, null);
});
test("Discover state roundtrips in its URL for Back, reload and deep links", () => {
  const state = { query: "xStock", category: "stock", page: 2, metrics: null, sort: { key: "market", direction: "descending" } } as const;
  assert.deepEqual(readDiscoverState(new URLSearchParams(discoverQuery(state))), {...state, metrics: null});
  const invalid = readDiscoverState(new URLSearchParams("page=-2&sort=unknown&category=unknown&direction=unknown"));
  assert.deepEqual(invalid, initial);
  assert.equal(selectDiscoverPage({ ...initial, page: 999 }).page, 2);
});
test("text and numeric sorts cover the full catalog in either direction", () => {
  const fixtures = brokerAssets.map(asset => ({ asset }));
  assert.equal(sortFinancialRows(fixtures, { key: "type", direction: "ascending" })[0].asset.type, "etf");
  assert.equal(sortFinancialRows(fixtures, { key: "type", direction: "descending" })[0].asset.type, "stock");
  assert.equal(sortFinancialRows(fixtures, { key: "market", direction: "ascending" })[0].asset.exchange, "AMEX");
  assert.equal(sortFinancialRows(fixtures, { key: "market", direction: "descending" })[0].asset.exchange, "NYSE");
  // Synthetic comparator cases only; no price-change observations enter the UI fixtures.
  const changes = [null, -0.2, 0.1].map((change, index) => ({ asset: { ...brokerAssets[index], change } }));
  assert.deepEqual(sortFinancialRows(changes, { key: "change", direction: "ascending" }).map(row => row.asset.change), [-0.2, 0.1, null]);
  assert.deepEqual(sortFinancialRows(changes, { key: "change", direction: "descending" }).map(row => row.asset.change), [0.1, -0.2, null]);
});
