import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import type { Asset } from "../lib/xstocks/catalog.mts";
import { estimatedTotal } from "../lib/portfolio/view.mts";
import {
  allocationSegments,
  investedView,
  positionsView,
  selectMarketAssets,
  type PositionRow,
} from "../app/broker/home/home-view.mts";

function asset(overrides: Partial<Asset> = {}): Asset {
  return {
    id: "aaplx",
    issuerId: "issuer-aapl",
    ticker: "AAPLx",
    name: "Apple xStock",
    underlying: "AAPL",
    exchange: "NASDAQ",
    type: "stock",
    logo: null,
    priceUsd: null,
    change: null,
    tokenIsin: "",
    underlyingIsin: null,
    description: "",
    mint: "XDmChzKHMWhtW6vSf4NEAFV7wiVptdMJu3BEBQZV5wc",
    decimals: 8,
    tokenProgram: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
    verification: "verified",
    halted: false,
    ...overrides,
  };
}

function row(overrides: { asset?: Partial<Asset>; quantity?: string; value?: number | null } = {}): PositionRow {
  return {
    asset: asset(overrides.asset ?? {}),
    quantity: overrides.quantity ?? "1",
    value: overrides.value === undefined ? 10 : overrides.value,
  };
}

test("confirmed empty holdings render a numeric zero total, never an unavailable state", () => {
  assert.deepEqual(investedView("empty", 0, [], 1_000), { kind: "empty", checkedAt: 1_000 });
});

test("a missing associated wallet is unavailable, never a fabricated $0.00", () => {
  assert.deepEqual(investedView("noWallet", null, [], 1_000), { kind: "unavailable" });
});

test("complete positive holdings show the total and a stock/ETF allocation", () => {
  const rows = [row({ value: 75 }), row({ value: 25, asset: { id: "spyx", ticker: "SPYx", type: "etf" } })];
  const total = estimatedTotal(rows.map((position) => position.value));
  assert.equal(total, 100);
  const view = investedView("holdings", total, rows, 2_000);
  assert.equal(view.kind, "value");
  if (view.kind !== "value") return;
  assert.equal(view.total, 100);
  assert.deepEqual(view.allocation, [
    { category: "stock", percentage: 75 },
    { category: "etf", percentage: 25 },
  ]);
});

test("partial, unavailable and stale valuations never fabricate a complete total", () => {
  const rows = [row({ value: 75 }), row({ value: null, asset: { id: "spyx", ticker: "SPYx" } })];
  assert.equal(estimatedTotal(rows.map((position) => position.value)), null);
  assert.equal(investedView("holdings", null, rows, 3_000).kind, "partial");
  assert.equal(investedView("unavailable", null, [], 3_000).kind, "unavailable");
  const stale = investedView("stale", 100, rows, 3_000);
  assert.equal(stale.kind, "stale");
  if (stale.kind === "stale") assert.equal(stale.checkedAt, 3_000);
});

test("allocation is omitted for unknown classifications, scaled/partial values and zero totals", () => {
  assert.equal(allocationSegments([row({ value: 10, asset: { type: null } })], 10), null);
  assert.equal(allocationSegments([row({ value: null })], 10), null);
  assert.equal(allocationSegments([row({ value: 10 })], 0), null);
  assert.equal(allocationSegments([row({ value: 10 })], null), null);
  assert.equal(allocationSegments([], 10), null);
  // A single-class portfolio produces one segment at 100%.
  assert.deepEqual(allocationSegments([row({ value: 10 })], 10), [{ category: "stock", percentage: 100 }]);
});

test("positions preview shows at most five rows sorted by descending value", () => {
  const rows = [3, 9, 1, 7, 5, 11].map((value, index) => row({ quantity: String(value), value, asset: { id: `a${index}`, ticker: `T${index}` } }));
  const view = positionsView("holdings", rows);
  assert.equal(view.kind, "rows");
  if (view.kind !== "rows") return;
  assert.equal(view.rows.length, 5);
  assert.deepEqual(view.rows.map((position) => position.value), [11, 9, 7, 5, 3]);
});

test("positions view maps loading, unavailable, no-wallet and empty states distinctly", () => {
  assert.deepEqual(positionsView("loading", []), { kind: "loading" });
  assert.deepEqual(positionsView("unavailable", []), { kind: "unavailable" });
  assert.deepEqual(positionsView("empty", []), { kind: "empty" });
  assert.deepEqual(positionsView("noWallet", []), { kind: "noWallet" });
});

test("allocation keeps both classes present when a share rounds to a boundary", () => {
  const tinyStock = [row({ value: 0.4 }), row({ value: 99.6, asset: { id: "spyx", ticker: "SPYx", type: "etf" } })];
  const segments = allocationSegments(tinyStock, 100);
  assert.deepEqual(segments, [
    { category: "stock", percentage: 1 },
    { category: "etf", percentage: 99 },
  ]);
  const tinyEtf = [row({ value: 99.6 }), row({ value: 0.4, asset: { id: "spyx", ticker: "SPYx", type: "etf" } })];
  assert.deepEqual(allocationSegments(tinyEtf, 100), [
    { category: "stock", percentage: 99 },
    { category: "etf", percentage: 1 },
  ]);
});

test("positions preview carries the market change without changing value ordering", () => {
  const change = { value: "1.5", reference: false, aggregate: false, stale: false };
  const rows = [row({ asset: { id: "a", ticker: "A" }, value: 5 }), { ...row({ asset: { id: "b", ticker: "B" }, value: 9 }), change }];
  const view = positionsView("holdings", rows);
  assert.equal(view.kind, "rows");
  if (view.kind !== "rows") return;
  assert.equal(view.rows[0].asset.id, "b");
  assert.deepEqual(view.rows[0].change, change);
  assert.equal(view.rows[1].change, undefined);
});

test("the invested total counts every position while the preview shows five", () => {
  const rows = Array.from({ length: 6 }, (_, index) =>
    row({ asset: { id: `a${index}`, ticker: `T${index}` }, value: 10 }),
  );
  assert.equal(estimatedTotal(rows.map((position) => position.value)), 60);
  const view = positionsView("holdings", rows);
  assert.equal(view.kind, "rows");
  if (view.kind === "rows") assert.equal(view.rows.length, 5);
});

test("market selection is deterministic, verified-only and limited", () => {
  const assets = [
    asset({ id: "zeta", ticker: "ZETAx" }),
    asset({ id: "alpha", ticker: "ALPHAx" }),
    asset({ id: "unverified", ticker: "BADx", verification: "unavailable" }),
    asset({ id: "unknown-type", ticker: "TYPE0x", type: null }),
    asset({ id: "spyx", ticker: "SPYx", type: "etf" }),
  ];
  assert.deepEqual(selectMarketAssets(assets, 4).map((item) => item.id), ["alpha", "spyx", "zeta"]);
  assert.deepEqual(selectMarketAssets(assets, 2).map((item) => item.id), ["alpha", "spyx"]);
  assert.deepEqual(selectMarketAssets(assets, 10).map((item) => item.id), ["alpha", "spyx", "zeta"]);
  assert.deepEqual(selectMarketAssets(assets, 0), []);
  // Input order must not affect the result.
  assert.deepEqual(selectMarketAssets([...assets].reverse(), 4).map((item) => item.id), ["alpha", "spyx", "zeta"]);
});

test("Home keeps server authorization and stays free of demo fixtures and provider SDKs", () => {
  const page = readFileSync(new URL("../app/(application)/(broker)/page.tsx", import.meta.url), "utf8");
  assert.match(page, /requireIdentity\("\/"\)/u);
  assert.doesNotMatch(page, /demoHoldings|valueHoldings|brokerAssets|demo-assets/u);
  const sources = [
    "../app/broker/home-overview.tsx",
    "../app/broker/home/home-layout.tsx",
    "../app/broker/home/invested-assets-panel.tsx",
    "../app/broker/home/positions-panel.tsx",
    "../app/broker/home/market-panel.tsx",
    "../app/broker/home/asset-row.tsx",
    "../app/broker/home/allocation-bar.tsx",
    "../app/broker/home/home-view.mts",
  ].map((path) => readFileSync(new URL(path, import.meta.url), "utf8"));
  const combined = sources.join("\n");
  for (const forbidden of [/demoHoldings|valueHoldings|brokerAssets/u, /@privy-io/u, /@solana\/kit/u, /\/api\/(?:assets|portfolio)/u, /\bfetch\(/u]) {
    assert.doesNotMatch(combined, forbidden);
  }
});
