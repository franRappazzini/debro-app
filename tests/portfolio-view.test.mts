import assert from "node:assert/strict";
import test from "node:test";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { portfolioOptions } from "../lib/data/portfolio.mts";
import { clearPrivateQueries, SessionRejected } from "../lib/data/queries.mts";
import { estimatedTotal, estimatedValue, exactQuantity, portfolioState } from "../lib/portfolio/view.mts";
import type { Portfolio, Position } from "../lib/portfolio/holdings.mts";
import { sortFinancialRows } from "../app/broker/table-data.mts";
const empty: Portfolio = { status: "fresh", cluster: "devnet", fetchedAt: 1_000, walletCount: 1, positions: [] };
test("no wallet, empty, loading, unavailable and stale are distinct", () => {
  assert.equal(portfolioState(undefined, false, 1_000), "loading");
  assert.equal(portfolioState(undefined, true, 1_000), "unavailable");
  assert.equal(portfolioState({ ...empty, walletCount: 0 }, false, 1_000), "noWallet");
  assert.equal(portfolioState(empty, false, 1_000), "empty");
  assert.equal(portfolioState(empty, false, 61_000), "stale");
  assert.equal(portfolioState(empty, true, 1_000), "stale");
});
test("indicative valuations require compatible units and a complete finite portfolio", () => {
  const position = { rawAmount: "123456789", baseAmount: "1.23456789", uiAmount: "2.46913578", scaled: false } as Position;
  assert.equal(estimatedValue(position, 10), 12.3456789);
  assert.equal(estimatedValue({ ...position, scaled: true }, 10), null);
  for (const price of [null, undefined, NaN, Infinity, -1]) assert.equal(estimatedValue(position, price), null);
  assert.equal(estimatedValue({ ...position, rawAmount: "9007199254740993" }, 10), null);
  assert.equal(estimatedTotal([10, null]), null); assert.equal(estimatedTotal([]), null);
  assert.equal(estimatedTotal([10, 20]), 30); assert.equal(estimatedTotal([Number.MAX_VALUE, Number.MAX_VALUE]), null);
});
test("quantity display/sorting preserves exact digits beyond safe integers", () => {
  assert.equal(exactQuantity("9007199254740993.00000001"), "9,007,199,254,740,993.00000001");
  const asset = { id: "test", ticker: "TEST", name: "Fixture", underlying: "TEST", exchange: null, type: null, logo: null, priceUsd: null, change: null };
  const rows = ["9007199254740993.1", "9007199254740993.01", "9.9"].map(quantity => ({ asset, quantity }));
  assert.deepEqual(sortFinancialRows(rows, { key: "quantity", direction: "ascending" }).map(row => row.quantity), ["9.9", "9007199254740993.01", "9007199254740993.1"]);
});
test("prefetch and Portfolio observers deduplicate; background refresh retains authorized data", async () => {
  const client = new QueryClient(); let requests = 0;
  const options = { ...portfolioOptions, queryFn: async () => { requests++; return empty; } };
  await Promise.all([client.prefetchQuery(options), client.fetchQuery(options), client.fetchQuery(options)]);
  await client.fetchQuery(options); assert.equal(requests, 1);
  let finish!: (value: Portfolio) => void;
  const observer = new QueryObserver(client, { ...options, queryFn: () => new Promise<Portfolio>(resolve => { finish = resolve; }) });
  const unsubscribe = observer.subscribe(() => {});
  const pending = observer.refetch();
  assert.deepEqual(observer.getCurrentResult().data, empty); assert.equal(observer.getCurrentResult().isPending, false);
  finish(empty); await pending;
  unsubscribe(); clearPrivateQueries(client);
});
test("Home and Portfolio share one query through concurrent mount, navigation and refresh", async () => {
  const client = new QueryClient(); let requests = 0;
  let finish!: (data: Portfolio) => void;
  const options = { ...portfolioOptions, queryFn: () => { requests++; return new Promise<Portfolio>(resolve => { finish = resolve; }); } };
  const prefetch = client.prefetchQuery(options);
  const home = new QueryObserver(client, options), portfolio = new QueryObserver(client, options);
  const unmountHome = home.subscribe(() => {}), unmountPortfolio = portfolio.subscribe(() => {});
  assert.equal(requests, 1); finish(empty); await prefetch;
  assert.equal(home.getCurrentResult().data, portfolio.getCurrentResult().data);
  unmountHome(); unmountPortfolio();
  const remount = new QueryObserver(client, options), unsubscribe = remount.subscribe(() => {});
  assert.equal(requests, 1); assert.equal(remount.getCurrentResult().isPending, false);
  const refresh = remount.refetch(); assert.equal(requests, 2);
  assert.equal(remount.getCurrentResult().data, empty); assert.equal(remount.getCurrentResult().isPending, false);
  finish(empty); await refresh; unsubscribe(); clearPrivateQueries(client);
});
test("RPC failure retains stale data; session disposal aborts late results", async () => {
  const client = new QueryClient();
  await client.fetchQuery({ ...portfolioOptions, queryFn: async () => empty });
  const observer = new QueryObserver(client, { ...portfolioOptions, queryFn: async () => { throw Error("RPC unavailable"); } });
  const unsubscribe = observer.subscribe(() => {}); await observer.refetch();
  assert.deepEqual(observer.getCurrentResult().data, empty); assert.equal(observer.getCurrentResult().isPending, false);
  assert.equal(portfolioState(observer.getCurrentResult().data, observer.getCurrentResult().isError, 1_001), "stale");
  unsubscribe(); clearPrivateQueries(client);
  let signal: AbortSignal | undefined, finish!: (value: Portfolio) => void;
  const pending = client.fetchQuery({ ...portfolioOptions, queryFn: context => { signal = context.signal; return new Promise<Portfolio>(resolve => { finish = resolve; }); } }).catch(() => null);
  clearPrivateQueries(client); assert.equal(signal?.aborted, true); finish(empty); await pending;
  assert.equal(client.getQueryData(portfolioOptions.queryKey), undefined);
});
test("Portfolio transport uses private request policy and rejects authorization failures", async () => {
  const original = globalThis.fetch;
  try {
    for (const status of [401, 403]) {
      globalThis.fetch = async (url, init) => { assert.equal(url, "/api/portfolio"); assert.equal(init?.cache, "no-store"); assert.equal(init?.credentials, "same-origin"); assert.ok(init?.signal); return new Response(null, { status }); };
      const client = new QueryClient();
      await assert.rejects(client.fetchQuery(portfolioOptions), SessionRejected); clearPrivateQueries(client);
    }
  } finally { globalThis.fetch = original; }
});

test("Mainnet display allows indexing delay and request latency across refresh cycles but remains bounded", () => {
  const data: Portfolio = { ...empty, cluster: "mainnet", positionsStatus: "fresh", indexedAt: 1_000, fetchedAt: 50_000 };
  assert.equal(portfolioState(data, false, 169_999), "empty");
  assert.equal(portfolioState(data, false, 170_000), "stale");
  assert.equal(portfolioState({ ...data, indexedAt: null }, false, 50_000), "stale");
  const lagged: Portfolio = { ...data, indexedAt: 90_000, fetchedAt: 150_000 };
  assert.equal(portfolioState(lagged, false, 209_999), "empty");
  assert.equal(portfolioState(lagged, false, 215_000), "empty");
  const refreshed = { ...lagged, indexedAt: 150_000, fetchedAt: 215_000 };
  assert.equal(portfolioState(refreshed, false, 274_999), "empty");
  assert.equal(portfolioState(refreshed, false, 330_000), "stale");
  assert.equal(portfolioState({ ...refreshed, fetchedAt: 260_000 }, false, 330_000), "stale");
});
