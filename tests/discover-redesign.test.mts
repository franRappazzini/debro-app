import assert from "node:assert/strict";
import test from "node:test";
import { brokerAssets } from "../app/broker/broker-data.mts";
import {
  discoverQuery,
  pageSize,
  readDiscoverState,
  selectDiscoverPage,
} from "../app/broker/table-data.mts";
import { discoverRange, discoverViewState } from "../app/broker/discover-view.mts";
import { defaultDiscoverMetrics, discoverColumnKeys, discoverSortKeyOrder, parseDiscoverMetrics } from "../app/broker/discover-metrics.mts";

const initial = readDiscoverState(new URLSearchParams());

test("Discover keeps the 25-row, ticker A–Z default and clamps out-of-range pages", () => {
  assert.equal(pageSize, 25);
  assert.deepEqual(initial, {
    query: "",
    category: "all",
    page: 1,
    sort: { key: "asset", direction: "ascending" },
    metrics: null,
  });
  const first = selectDiscoverPage(initial);
  assert.equal(first.rows.length, 25);
  assert.equal(first.total, 30);
  assert.equal(first.pages, 2);
  assert.equal(selectDiscoverPage({ ...initial, page: 2 }).rows.length, 5);
  assert.equal(selectDiscoverPage({ ...initial, page: 999 }).page, 2);
  assert.equal(selectDiscoverPage({ ...initial, page: 999 }).rows.length, 5);
});

test("unsupported sorts normalize while every known metric sort is available", () => {
  for (const url of ["sort=unknown", "sort=unknown&direction=descending"]) {
    assert.deepEqual(readDiscoverState(new URLSearchParams(url)).sort, { key: "asset", direction: "ascending" }, url);
  }
  assert.deepEqual(readDiscoverState(new URLSearchParams("sort=price&direction=descending")).sort, { key: "price", direction: "descending" });
  for (const key of ["change", "change7d", "change30d", "change1y", "volume", "cap", "liquidity"] as const) {
    assert.deepEqual(readDiscoverState(new URLSearchParams(`sort=${key}&direction=descending`)).sort, { key, direction: "descending" }, key);
  }
  // Supported keys still honor the direction flag.
  assert.deepEqual(readDiscoverState(new URLSearchParams("sort=type&direction=descending")).sort, { key: "type", direction: "descending" });
  assert.deepEqual(readDiscoverState(new URLSearchParams("sort=market")).sort, { key: "market", direction: "ascending" });
  assert.deepEqual(readDiscoverState(new URLSearchParams("sort=asset&direction=descending")).sort, { key: "asset", direction: "descending" });
});

test("supported Discover sorts are deterministic and unknown values stay last", () => {
  const asc = (key: "asset" | "type" | "market", direction: "ascending" | "descending") =>
    selectDiscoverPage({ ...initial, sort: { key, direction } });
  assert.equal(asc("type", "ascending").rows[0].asset.type, "etf");
  assert.equal(asc("type", "descending").rows[0].asset.type, "stock");
  assert.equal(asc("market", "ascending").rows[0].asset.exchange, "AMEX");
  assert.equal(asc("market", "descending").rows[0].asset.exchange, "NYSE");
  const assets = [brokerAssets[0], { ...brokerAssets[1], exchange: null, type: null }];
  for (const direction of ["ascending", "descending"] as const) {
    assert.equal(selectDiscoverPage({ ...initial, sort: { key: "market", direction } }, assets).rows.at(-1)!.asset.exchange, null);
    assert.equal(selectDiscoverPage({ ...initial, sort: { key: "type", direction } }, assets).rows.at(-1)!.asset.type, null);
  }
});

test("filters and search compose on the full catalog before pagination", () => {
  const etfs = selectDiscoverPage({ ...initial, category: "etf" });
  assert.equal(etfs.total, 2);
  assert.equal(selectDiscoverPage({ ...initial, category: "stock" }).total, 28);
  assert.equal(selectDiscoverPage({ ...initial, query: " apple ", category: "stock" }).total, 1);
  assert.equal(selectDiscoverPage({ ...initial, query: "AAPL", category: "etf" }).total, 0);
  // A filtered page that no longer exists falls back to a valid page.
  assert.equal(selectDiscoverPage({ ...initial, query: "not present", page: 2 }).page, 1);
});

test("Discover URL state round-trips supported sort, category, query and page", () => {
  const state = { query: "xStock", category: "stock", page: 2, metrics: null, sort: { key: "type", direction: "descending" } } as const;
  assert.deepEqual(readDiscoverState(new URLSearchParams(discoverQuery(state))), {...state, metrics: null});
  assert.equal(discoverQuery(initial), "");
  assert.equal(discoverQuery({ ...initial, sort: { key: "asset", direction: "descending" } }), "direction=descending");
  assert.equal(discoverQuery({ ...initial, page: 2 }), "page=2");
});

test("failure, empty catalog and filtered-empty results stay distinct", () => {
  assert.equal(discoverViewState({ status: "error", catalogAssets: 30, total: 0 }), "unavailable");
  // A retrieval failure stays unavailable even if a stale asset count exists.
  assert.equal(discoverViewState({ status: "error", catalogAssets: 0, total: 0 }), "unavailable");
  assert.equal(discoverViewState({ status: "fresh", catalogAssets: 0, total: 0 }), "catalog-empty");
  assert.equal(discoverViewState({ status: "fresh", catalogAssets: 30, total: 0 }), "filtered-empty");
  assert.equal(discoverViewState({ status: "fresh", catalogAssets: 30, total: 4 }), "rows");
  assert.equal(discoverViewState({ status: "stale", catalogAssets: 30, total: 4 }), "rows");
});

test("pagination ranges use visible rows and never fabricate a count", () => {
  assert.deepEqual(discoverRange(1, 25, 25), { start: 1, end: 25 });
  assert.deepEqual(discoverRange(2, 25, 5), { start: 26, end: 30 });
  assert.deepEqual(discoverRange(6, 25, 1), { start: 126, end: 126 });
  assert.deepEqual(discoverRange(1, 25, 0), { start: 0, end: 0 });
  assert.deepEqual(discoverRange(0, 25, 5), { start: 0, end: 0 });
  assert.deepEqual(discoverRange(1, 0, 5), { start: 0, end: 0 });
});

const marketAsset = (overrides: Partial<(typeof brokerAssets)[number]>) => ({ ...brokerAssets[0], ...overrides });

test("Type stays fixed alongside default, custom and empty metric selections", () => {
  assert.deepEqual(defaultDiscoverMetrics, ["change7d", "change30d"]);
  assert.deepEqual(discoverColumnKeys(defaultDiscoverMetrics), ["asset", "type", "price", "change7d", "change30d", "sparkline"]);
  assert.deepEqual(discoverColumnKeys(["liquidity", "change1y"]), ["asset", "type", "price", "change1y", "liquidity", "sparkline"]);
  assert.deepEqual(discoverColumnKeys([]), ["asset", "type", "price", "sparkline"]);
  assert.deepEqual(parseDiscoverMetrics(null), ["change7d", "change30d"]);
  // An explicit empty selection is distinct from an absent one.
  assert.deepEqual(parseDiscoverMetrics(""), []);
  assert.deepEqual(parseDiscoverMetrics("change30d,unknown,change30d,cap"), ["change30d", "cap"]);
  assert.deepEqual(discoverSortKeyOrder, ["asset", "type", "market", "price", "change", "change7d", "change30d", "change1y", "volume", "cap", "liquidity"]);
});

test("return and statistic sorts keep unknown values last and ties in ticker order", () => {
  const rows = [
    marketAsset({ id: "c", ticker: "Cx", returns: { change7dPercent: "5", change30dPercent: null, change1yPercent: "0" }, volume24hUsd: "20" }),
    marketAsset({ id: "a", ticker: "Ax", returns: { change7dPercent: "5", change30dPercent: "-2", change1yPercent: null }, volume24hUsd: null }),
    marketAsset({ id: "b", ticker: "Bx", returns: null, volume24hUsd: "10" }),
  ];
  const order = (key: "change7d" | "change30d" | "change1y" | "volume", direction: "ascending" | "descending") =>
    selectDiscoverPage({ ...initial, sort: { key, direction } }, rows).rows.map((row) => row.asset.ticker);
  assert.deepEqual(order("change7d", "ascending"), ["Ax", "Cx", "Bx"]);
  assert.deepEqual(order("change7d", "descending"), ["Ax", "Cx", "Bx"]);
  assert.deepEqual(order("change30d", "ascending"), ["Ax", "Bx", "Cx"]);
  assert.deepEqual(order("change1y", "descending"), ["Cx", "Ax", "Bx"]);
  assert.deepEqual(order("volume", "ascending"), ["Bx", "Cx", "Ax"]);
});

test("metric selection round-trips through the Discover URL", () => {
  const state = { ...initial, metrics: "change30d,cap" };
  assert.equal(discoverQuery(state), "metrics=change30d%2Ccap");
  assert.equal(readDiscoverState(new URLSearchParams(discoverQuery(state))).metrics, "change30d,cap");
  assert.equal(readDiscoverState(new URLSearchParams(discoverQuery({ ...initial, metrics: "" }))).metrics, "");
  assert.equal(discoverQuery({ ...initial, metrics: null }), "");
});
