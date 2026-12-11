import assert from "node:assert/strict";
import test from "node:test";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { portfolioOptions } from "../lib/data/portfolio.mts";
import { clearPrivateQueries, SessionRejected } from "../lib/data/queries.mts";
import { compatibleMarketValuation, estimatedTotal, estimatedValue, exactQuantity, portfolioState, retainPortfolioEvidence } from "../lib/portfolio/view.mts";
import { portfolioDisplayFreshness } from "../lib/portfolio/funds-view.mts";

import type { Portfolio, Position } from "../lib/portfolio/holdings.mts";
import type { MarketAsset } from "../lib/market-data/contract.mts";
import { sortFinancialRows } from "../app/broker/table-data.mts";
const empty: Portfolio = { status: "fresh", cluster: "devnet", fetchedAt: 1_000, walletCount: 1, positions: [] };
test("late finalized RPC snapshots cannot replace newer wallet evidence", () => {
  const balances = [{ address: "wallet-a", solLamports: "9", usdcTotalAtoms: "7", usdcAvailableAtoms: "7" }];
  const current: Portfolio = { ...empty, cluster: "mainnet", associatedWallets: ["wallet-a", "wallet-b"], walletBalances: balances,
    observationSlots: { sol: "100", tokenPrograms: { token: "102", token2022: "103" } } };
  const next = { ...current, fetchedAt: 2_000, observationSlots: { sol: "101", tokenPrograms: { token: "101", token2022: "104" } } };
  assert.equal(retainPortfolioEvidence(current, next), current);
  assert.equal(retainPortfolioEvidence(current, { ...next, observationSlots: { sol: "99", tokenPrograms: { token: "103", token2022: "104" } } }), current);
  const newer = { ...next, observationSlots: { sol: "101", tokenPrograms: { token: "103", token2022: "104" } } };
  assert.equal(retainPortfolioEvidence(current, newer), newer);
  const otherWallet = { ...next, walletBalances: [{ ...balances[0], address: "wallet-b" }] };
  assert.equal(retainPortfolioEvidence(current, otherWallet), otherWallet);
});
test("no wallet, empty, loading, unavailable and stale are distinct", () => {
  assert.equal(portfolioState(undefined, false, 1_000), "loading");
  assert.equal(portfolioState(undefined, true, 1_000), "unavailable");
  assert.equal(portfolioState({ ...empty, walletCount: 0 }, false, 1_000), "noWallet");
  assert.equal(portfolioState(empty, false, 1_000), "empty");
  assert.equal(portfolioState(empty, false, 61_000), "empty");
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
test("CoinGecko price values current RPC quantities only when price units are provably compatible", () => {
  const position = { asset: { id: "asset", mint: "mint", verification: "verified" }, rawAmount: "200", baseAmount: "2", uiAmount: "2", multiplier: 1, scaled: true } as Position;
  const market = { assetId: "asset", mint: "mint", network: "solana-mainnet", priceScope: "individual_xstock", priceFreshness: "fresh", indicativePriceUsd: "10" } as const;
  assert.deepEqual(compatibleMarketValuation(position, market as never), { price: 10, value: 20, stale: false, observedAt: null, basis: "market_price" });
  assert.deepEqual(compatibleMarketValuation({ ...position, rawAmount: "300", baseAmount: "3", uiAmount: "3" }, market as never), { price: 10, value: 30, stale: false, observedAt: null, basis: "market_price" });
  // An aged observation stays an honestly marked last-known valuation.
  assert.deepEqual(compatibleMarketValuation(position, { ...market, priceFreshness: "stale" } as never), { price: 10, value: 20, stale: true, observedAt: null, basis: "market_price" });
  for (const changed of [{ multiplier: 2 }, { uiAmount: "4" }, { rawAmount: "9007199254740993" }])
    assert.equal(compatibleMarketValuation({ ...position, ...changed }, market as never), null);
  for (const changed of [{ mint: "other" }, { priceScope: "aggregated_rwa" }, { priceFreshness: "unavailable" }, { indicativePriceUsd: "NaN" }])
    assert.equal(compatibleMarketValuation(position, { ...market, ...changed } as never), null);
});
test("on-chain CoinGecko supply and FDV establish base-token pricing for scaled RPC quantities", () => {
  const position = { asset: { id: "aaplx", mint: "mint", verification: "verified" }, rawAmount: "100000000", decimals: 8,
    baseAmount: "1", uiAmount: "1.0038023", multiplier: 1.0038023030588032, scaled: true } as Position;
  // Public CoinGecko/GeckoTerminal AAPLx token data and its finalized mint
  // supply were read independently on 2026-12-07; no user wallet is involved.
  const market = { assetId: "aaplx", mint: "mint", network: "solana-mainnet", statisticsFreshness: "fresh",
    onchainValuation: { rawSupply: "15376017448776.0", normalizedSupply: "153760.17448776",
      priceUsd: "350.7646616487", fdvUsd: "53933635.5792434" } } as unknown as MarketAsset;
  const value = compatibleMarketValuation(position, market)!;
  assert.equal(value.value, 350.7646616487);
  assert.equal(value.stale, false);
  assert.ok(Math.abs(value.price - 349.436) < 0.001);
  const quote = market.onchainValuation!;
  for (const change of [{ rawSupply: "15376017448777.0" }, { normalizedSupply: "153760.18" }, { fdvUsd: "1" }, { priceUsd: "0" }])
    assert.equal(compatibleMarketValuation(position, { ...market, onchainValuation: { ...quote, ...change } } as never), null);
  assert.equal(compatibleMarketValuation({ ...position, baseAmount: "2" }, market), null);
  // An aged but internally consistent supply/FDV quote remains last known, never fresh.
  assert.deepEqual(compatibleMarketValuation(position, { ...market, statisticsFreshness: "stale" } as never), { ...value, stale: true });
  assert.equal(compatibleMarketValuation(position, { ...market, statisticsFreshness: "unavailable" } as never), null);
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

test("a complete five-minute cycle retains successful holdings and uses the next observation after refresh", () => {
  const snapshot: Portfolio = { ...empty, cluster: "mainnet", positionsStatus: "fresh", fundsStatus: "fresh",
    indexedAt: 40_000, fetchedAt: 50_000 };
  const cycle = [
    [50_000, "fresh"], [169_999, "fresh"], [170_000, "cached"],
    [220_000, "cached"], [349_999, "cached"], [350_000, "cached"], [350_001, "stale"],
  ] as const;
  for (const [now, freshness] of cycle) {
    assert.equal(portfolioDisplayFreshness(snapshot.fetchedAt, snapshot.indexedAt, now, false), freshness);
    assert.equal(portfolioState(snapshot, false, now), freshness === "stale" ? "stale" : "empty");
  }
  const refreshed = { ...snapshot, indexedAt: 345_000, fetchedAt: 352_000 };
  assert.equal(portfolioDisplayFreshness(refreshed.fetchedAt, refreshed.indexedAt, 352_000, false), "fresh");
  assert.equal(refreshed.indexedAt, 345_000);
});

test("an old provider response, failed refresh or catch-up snapshot cannot pass as normally cached", () => {
  const snapshot: Portfolio = { ...empty, cluster: "mainnet", positionsStatus: "fresh", fundsStatus: "fresh",
    indexedAt: 20_000, fetchedAt: 50_000 };
  assert.equal(portfolioDisplayFreshness(snapshot.fetchedAt, snapshot.indexedAt, 199_999, false), "cached");
  for (const now of [51_000, 250_000]) {
    assert.equal(portfolioState(snapshot, true, now), "stale");
    assert.equal(portfolioState({ ...snapshot, positionsStatus: "stale", fundsStatus: "stale" }, false, now), "stale");
  }
  assert.equal(portfolioState({ ...snapshot, indexedAt: null }, false, 50_000), "stale");
  assert.equal(portfolioState({ ...snapshot, fetchedAt: 200_000 }, false, 200_000), "stale");
});

test("a direct Mainnet RPC snapshot does not require an indexer timestamp", () => {
  const snapshot: Portfolio = { ...empty, cluster: "mainnet", positionsStatus: "fresh", fundsStatus: "fresh", fetchedAt: 1_000 };
  assert.equal(portfolioState(snapshot, false, 1_001), "empty");
});
