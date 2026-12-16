import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { refreshAfterSettlement, selectedPortfolioOptions } from "../lib/data/portfolio.mts";
import { clearPrivateQueries } from "../lib/data/queries.mts";
import { createJupiterMarketAdapters } from "../lib/market-data/jupiter/adapter.mts";
import type { MarketObservation } from "../lib/market-data/observation-cache.mts";
import type { JupiterPrice } from "../lib/market-data/jupiter/records.mts";
import { createJupiterOptionalGet } from "../lib/market-data/jupiter-optional-get.mts";
import { createJupiterPortfolioHandler } from "../lib/portfolio/jupiter-portfolio.mts";
import { jupiterPositionValue, totalJupiterPositionValues } from "../lib/portfolio/jupiter-portfolio-display.mts";
import type { Portfolio } from "../lib/portfolio/holdings.mts";
import { createJupiterCoordinator, localJupiterQuota } from "../lib/transactions/jupiter-request-coordinator.mts";
import {
  createPortfolioFixtureRpc, portfolioFixtureAssets, portfolioFixtureBasis, portfolioFixtureWallets,
} from "./fixtures/jupiter-portfolio.mts";

const [apple, tesla] = portfolioFixtureAssets;
const [walletA, walletB] = portfolioFixtureWallets;
const endpoint = "https://fixture.invalid/api/portfolio";

function fixture({ proof = portfolioFixtureBasis as (observation: MarketObservation<JupiterPrice>) =>
  ReturnType<typeof portfolioFixtureBasis> | (Omit<NonNullable<ReturnType<typeof portfolioFixtureBasis>>, "kind"> & { kind: "scaled"; multiplier: number }),
  missing = new Set<string>() } = {}) {
  const rpc = createPortfolioFixtureRpc();
  const requests: string[][] = [];
  const clock = { offset: 0, limited: false };
  const now = () => Date.now() + clock.offset;
  const coordinator = createJupiterCoordinator(localJupiterQuota(now), 30);
  const dispatch = createJupiterOptionalGet({ coordinator, now, fetcher: async input => {
    const url = new URL(String(input));
    assert.equal(url.pathname, "/price/v3");
    const mints = url.searchParams.get("ids")!.split(",");
    requests.push(mints);
    if (clock.limited) return new Response("", { status: 429, headers: { "Retry-After": "60" } });
    const rows = mints.filter(mint => !missing.has(mint)).map(mint =>
      `"${mint}":{"usdPrice":0.1234567890123456789,"decimals":8,"priceChange24h":null,"liquidity":1200,"blockId":150,"createdAt":"2024-01-01T00:00:00.000Z"}`);
    return new Response(`{${rows.join(",")}}`);
  } });
  const market = createJupiterMarketAdapters({ now, get: (url, signal, parse) => dispatch(url, {}, signal, parse) });
  const handler = createJupiterPortfolioHandler({ rpc: rpc.rpc, price: market.price, priceBasis: proof, now,
    verify: async token => token === "a" || token === "b" ? {
      userId: token, sessionId: token + "-session", expiresAt: Math.floor(now() / 1000) + 300,
    } : null,
    resolve: async user => user === "a" ? [walletA, walletB] : [walletB],
  });
  const fetch = (wallet: string, { token = "a", slot, asset, signal }: { token?: string; slot?: string; asset?: string; signal?: AbortSignal } = {}) =>
    handler(new Request(endpoint + `?wallet=${wallet}${slot === undefined ? "" : "&minSlot=" + slot}${asset ? "&asset=" + asset : ""}`, { signal }), token);
  return { ...rpc, requests, clock, market, handler, fetch, now };
}

test("associated RPC holdings use exact quantities and independent Price V3 basis, with no wallet or balance in provider calls", async () => {
  const f = fixture({ missing: new Set([tesla.mint]) });
  await f.market.price([apple.mint, tesla.mint]); // Home/Discover projection warms the same public instance.
  assert.equal((await f.fetch(walletA, { token: "b" })).status, 503);
  assert.equal((await f.fetch(walletA, { token: "invalid" })).status, 401);
  assert.equal(f.calls.length, 0);
  const first = await f.fetch(walletA);
  assert.equal(first.status, 200);
  assert.match(first.headers.get("cache-control")!, /private, no-store/u);
  const a: Portfolio = await first.json();
  assert.equal(a.solLamports, "9007199254740993");
  assert.equal(a.usdcTotalAtoms, "1234567");
  assert.equal(a.walletBalances?.[0].address, walletA);
  assert.equal(a.positions.length, 2);
  const position = a.positions.find(position => position.asset.mint === apple.mint)!;
  assert.equal(position.rawAmount, "150000000");
  assert.equal(position.accounts, 3); // Two positive accounts plus one externally funded account at zero.
  assert.equal(position.uiAmount, "2.25");
  assert.deepEqual(a.jupiterValuations?.[apple.mint], {
    atoms: "150000000", multiplier: 1.5, priceUsd: null,
    valueUsd: "0.18518518351851851835", validUntil: a.jupiterValuations?.[apple.mint].validUntil,
  });
  const values = a.positions.map(position => jupiterPositionValue(a.jupiterValuations!, position, f.now()));
  assert.equal(values.filter(Boolean).length, 1);
  assert.equal(totalJupiterPositionValues(values), null);

  const b: Portfolio = await (await f.fetch(walletB)).json();
  assert.equal(b.solLamports, "24");
  assert.equal(b.positions[0].rawAmount, "80000000");
  assert.equal(b.jupiterValuations?.[apple.mint].valueUsd, "0.09876543120987654312");
  assert.equal(b.tokenAccounts?.every(row => row.owner === walletB), true);
  assert.deepEqual(f.requests, [[apple.mint, tesla.mint].sort()]);
});

test("unknown, wrong-multiplier and stale bases withhold value while preserving authoritative holdings", async () => {
  for (const proof of [
    () => null,
    (observation: MarketObservation<JupiterPrice>) => ({ ...portfolioFixtureBasis(observation)!, kind: "scaled" as const, multiplier: 3 }),
    (observation: MarketObservation<JupiterPrice>) => ({ ...portfolioFixtureBasis(observation)!, observedAt: observation.retrievedAt - 70_000 }),
  ]) {
    const f = fixture({ proof });
    const result: Portfolio = await (await f.fetch(walletB)).json();
    assert.equal(result.positions[0].rawAmount, "80000000");
    assert.deepEqual(result.jupiterValuations, {});
  }

  const f = fixture({ proof: observation => ({ ...portfolioFixtureBasis(observation)!, kind: "scaled", multiplier: 1.5 }) });
  const before: Portfolio = await (await f.fetch(walletB)).json();
  assert.equal(before.jupiterValuations?.[apple.mint].valueUsd, "0.14814814681481481468");
  assert.equal(before.jupiterValuations?.[apple.mint].priceUsd, "0.1234567890123456789");
  assert.equal(jupiterPositionValue(before.jupiterValuations!, before.positions[0], before.positions[0].multiplierChangeAt!), null);
  f.state.activatesAt = Math.floor(Date.now() / 1000) - 1;
  const after: Portfolio = await (await f.fetch(walletB)).json();
  assert.equal(after.positions[0].multiplier, 2.5);
  assert.equal(after.positions[0].uiAmount, "2");
  assert.deepEqual(after.jupiterValuations, {});
  assert.equal(f.requests.length, 1);
});

test("a throwing price-basis resolver withholds only that mark and preserves RPC quantities", async () => {
  const f = fixture({ proof: observation => {
    if (observation.value.identity.mint === tesla.mint) throw new Error("fixture evidence could not be resolved");
    return portfolioFixtureBasis(observation);
  } });
  const response = await f.fetch(walletA);
  assert.equal(response.status, 200);
  const snapshot: Portfolio = await response.json();
  assert.equal(snapshot.positions.length, 2);
  assert.equal(snapshot.jupiterValuations?.[apple.mint].valueUsd, "0.18518518351851851835");
  assert.equal(snapshot.jupiterValuations?.[tesla.mint], undefined);
  assert.equal(totalJupiterPositionValues(snapshot.positions.map(position =>
    jupiterPositionValue(snapshot.jupiterValuations!, position, f.now()))), null);
});

test("wrong cluster, lagging slots and stale/429 price do not fabricate value", async () => {
  const f = fixture();
  f.state.genesis = "wrong-cluster";
  assert.equal((await f.fetch(walletB)).status, 503);
  assert.equal(f.calls.length, 1);
  assert.equal(f.requests.length, 0);
  f.state.genesis = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
  assert.equal((await f.fetch(walletB, { slot: "121" })).status, 503);
  f.state.laggingTokenProgram = true;
  const lagged: Portfolio = await (await f.fetch(walletB, { slot: "120" })).json();
  assert.equal(lagged.positionsStatus, "unavailable");
  assert.deepEqual(lagged.jupiterValuations, {});
  assert.equal(f.requests.length, 0);
  f.state.laggingTokenProgram = false;

  const fresh: Portfolio = await (await f.fetch(walletB)).json();
  assert.equal(fresh.positionsStatus, "fresh");
  assert.equal(f.requests.length, 1);
  f.clock.offset = 61_000;
  f.clock.limited = true;
  for (let i = 0; i < 2; i++) {
    const limited: Portfolio = await (await f.fetch(walletB)).json();
    assert.equal(limited.positions.length, 1);
    assert.deepEqual(limited.jupiterValuations, {});
  }
  assert.equal(f.requests.length, 2, "429 cooldown prevents a second provider dispatch");
});

test("wallet switch, logout and one finalized scoped refresh use existing private query semantics", async t => {
  const f = fixture();
  let rpcAborted = false;
  const waiting = Promise.withResolvers<void>();
  f.state.beforeBalance = (wallet, signal) => wallet === walletB ? Promise.resolve() : new Promise((_resolve, reject) => {
    waiting.resolve();
    signal!.addEventListener("abort", () => { rpcAborted = true; reject(signal!.reason); }, { once: true });
  });
  await f.market.price([apple.mint, tesla.mint]);
  t.mock.method(globalThis, "fetch", (url: string | URL | Request, init?: RequestInit) => f.handler(new Request(new URL(String(url), endpoint), init), "a"));
  const client = new QueryClient();
  const observer = new QueryObserver(client, selectedPortfolioOptions(walletA));
  const unsubscribe = observer.subscribe(() => {});
  await waiting.promise;
  observer.setOptions(selectedPortfolioOptions(walletB));
  for (let i = 0; i < 30 && !observer.getCurrentResult().data; i++) await pause(5);
  assert.equal(rpcAborted, true);
  assert.equal(observer.getCurrentResult().data?.walletBalances?.[0].address, walletB);
  assert.equal(client.getQueryData(selectedPortfolioOptions(walletA).queryKey), undefined);

  // RPC slot comes from a fixture finalized effect. No executable packet or signing.
  f.state.beforeBalance = async () => {};
  observer.setOptions(selectedPortfolioOptions(walletA));
  await client.fetchQuery(selectedPortfolioOptions(walletA));
  f.state.depositAtoms = "50000000";
  f.state.slot = BigInt(121);
  const fresh = await refreshAfterSettlement(client, "fixture-finalized", "121", walletA, apple.assetId);
  assert.equal(fresh, true);
  const snapshot = client.getQueryData<Portfolio>(selectedPortfolioOptions(walletA).queryKey)!;
  assert.equal(snapshot.focusedSlots?.mints[apple.mint], "121");
  assert.equal(snapshot.positions.find(position => position.asset.mint === apple.mint)?.rawAmount, "200000000");
  assert.equal(snapshot.jupiterValuations?.[apple.mint].valueUsd, "0.2469135780246913578");
  const rpcAfterRefresh = f.calls.length;
  await refreshAfterSettlement(client, "fixture-finalized", "121", walletA, apple.assetId);
  assert.equal(f.calls.length, rpcAfterRefresh);
  assert.equal(f.requests.length, 1);

  // A subsequent navigation after clearing the session cannot recover balances from the old query.
  unsubscribe();
  clearPrivateQueries(client);
  assert.equal(client.getQueryCache().getAll().length, 0);
  const unauthorized = await f.fetch(walletA, { token: "signed-out" });
  assert.equal(unauthorized.status, 401);
  assert.equal(f.calls.length, rpcAfterRefresh);
});
