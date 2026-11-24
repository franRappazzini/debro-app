import assert from "node:assert/strict";
import test from "node:test";
import { parseAsset, type Catalog } from "../lib/xstocks/catalog.mts";
import { searchCatalog, snapshotStatus } from "../lib/xstocks/view.mts";
import { catalogCharts, findCatalogAsset } from "../app/design-preview/catalog-presentation.mts";
import { fixtures } from "../scripts/xstocks-fixtures/offline-catalog.mjs";
import { selectDiscoverPage, readDiscoverState } from "../app/design-preview/table-data.mts";
const assets = fixtures.map(parseAsset);
const snapshot: Catalog = { status: "fresh", assets, fetchedAt: 1_000, environment: "development", cluster: "devnet" };

test("official search/Discover use the supplied catalog and keep filtering, sorting and pagination", () => {
  assert.deepEqual(searchCatalog("", assets), []);
  assert.equal(searchCatalog(" apple ", assets)[0].ticker, "AAPLx");
  assert.equal(searchCatalog("TEST27", assets)[0].ticker, "TEST27p");
  assert.equal(searchCatalog("NVDA", assets).length, 0);
  const state = readDiscoverState(new URLSearchParams());
  assert.equal(selectDiscoverPage(state, assets).total, 30);
  assert.equal(selectDiscoverPage(state, assets).rows.length, 25);
  assert.equal(selectDiscoverPage({ ...state, page: 2 }, assets).rows.length, 5);
  assert.equal(selectDiscoverPage({ ...state, category: "stock" }, assets).total, 1);
  assert.equal(selectDiscoverPage({ ...state, category: "etf" }, assets).rows[0].asset.ticker, "SPYx");
  assert.equal(selectDiscoverPage({ ...state, query: "TEST27" }, assets).rows[0].asset.ticker, "TEST27p");
  assert.ok(selectDiscoverPage(state, assets).rows.every(row => row.asset.priceUsd === null));
});
test("browser snapshots become stale and expire even without navigation or an upstream request", () => {
  assert.equal(snapshotStatus(snapshot, 1_000), "fresh");
  assert.equal(snapshotStatus(snapshot, 61_000), "stale");
  assert.equal(snapshotStatus(snapshot, 301_000), "stale");
  assert.equal(snapshotStatus(snapshot, 301_001), "error");
  assert.equal(snapshotStatus({ ...snapshot, status: "stale" }, 1_001), "stale");
  assert.equal(snapshotStatus({ ...snapshot, status: "error" }, 1_001), "error");
});
test("legacy URLs resolve only official assets; no fixture metadata or prices are substituted", () => {
  assert.equal(findCatalogAsset("apple", assets), assets[0]);
  assert.equal(findCatalogAsset("aaplx", assets), assets[0]);
  assert.equal(findCatalogAsset("nvidia", assets), undefined);
  assert.equal(findCatalogAsset("test27p", assets)?.ticker, "TEST27p");
  assert.equal(findCatalogAsset("apple", assets)?.priceUsd, null);
});
test("charts retain reviewed mappings only for matching official instrument identity", () => {
  assert.equal(catalogCharts(assets[0]).tokenChart?.symbol, "KRAKEN:AAPLXUSD");
  assert.equal(catalogCharts(assets[0]).underlyingChart?.symbol, "NASDAQ:AAPL");
  assert.equal(catalogCharts({ ...assets[0], ticker: "AAPLp" }).tokenChart, null);
  assert.equal(catalogCharts({ ...assets[0], tokenIsin: "different" }).tokenChart, null);
  assert.equal(catalogCharts({ ...assets[0], underlyingIsin: "different" }).underlyingChart, null);
  assert.equal(catalogCharts({ ...assets[0], exchange: "OTHER" }).underlyingChart, null);
});
