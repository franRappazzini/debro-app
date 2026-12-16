import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import {
  createMarketObservationCache, marketObservationPolicies, type MarketBatchEntry, type MarketObservation,
} from "../lib/market-data/observation-cache.mts";
import { verifiedAssets } from "../lib/market-data/verified-assets.mts";

const scope = { provider: "fixture", schema: "v1", network: "solana-mainnet", dataset: "price", priceBasis: "unknown" };
const observed = (value: string, retrievedAt: number, observedAt: number | null = null, order?: number): MarketObservation<string> =>
  ({ kind: "observed", value, retrievedAt, observedAt, order });

test("one public cache serves full and targeted reads across warm routes and wallet changes", async () => {
  const mints = [...verifiedAssets.map(asset => asset.mint),
    "So11111111111111111111111111111111111111112", "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"];
  const priceCalls: string[][] = [];
  const statsCalls: string[][] = [];
  function cache(dataset: "price" | "stats", calls: string[][]) {
    return createMarketObservationCache({
      scope: { ...scope, dataset },
      policy: marketObservationPolicies[dataset],
      now: () => 10_000,
      load: async subset => {
        calls.push([...subset]);
        return new Map(subset.map(mint => [mint, observed(mint, 10_000)]));
      },
    });
  }
  const prices = cache("price", priceCalls);
  const stats = cache("stats", statsCalls);
  const [cold, enrichment] = await Promise.all([prices.read(mints), stats.read(mints)]);
  assert.deepEqual(cold.map(row => row.mint), mints);
  assert.equal(enrichment.length, mints.length);
  assert.deepEqual(priceCalls.map(batch => batch.length), [50, 50, 10]);
  assert.deepEqual(statsCalls.map(batch => batch.length), [100, 10]);
  assert.deepEqual(priceCalls.flat(), [...mints].sort());

  // Read the same public universe through Discover, a targeted detail and two
  // holdings sets. The changed private wallet never namespaces public data.
  await prices.read(mints);
  await prices.read([mints[10]]);
  await prices.read(mints.slice(0, 20));
  await prices.read(mints.slice(20, 30));
  await stats.read([mints[10]]);
  assert.equal(priceCalls.length, 3);
  assert.equal(statsCalls.length, 2);
});

test("overlapping reads join only missing mints, batch in stable order and bound concurrency", async () => {
  const calls: string[][] = [];
  const gates = Array.from({ length: 3 }, () => Promise.withResolvers<void>());
  const cache = createMarketObservationCache({
    scope, policy: { ...marketObservationPolicies.price, batchSize: 2, concurrency: 1 },
    now: () => 10_000,
    load: async mints => {
      const index = calls.push([...mints]) - 1;
      await gates[index].promise;
      return new Map(mints.map(mint => [mint, observed(mint, 10_000)]));
    },
  });

  const a = cache.read(["c", "a", "a"]);
  const b = cache.read(["c", "b"]);
  await setImmediate();
  assert.deepEqual(calls, [["a", "b"]]);
  const c = cache.read(["a", "d", "e"]);
  gates[0].resolve();
  await setImmediate();
  assert.deepEqual(calls, [["a", "b"], ["c", "d"]]);
  gates[1].resolve();
  await setImmediate();
  assert.deepEqual(calls, [["a", "b"], ["c", "d"], ["e"]]);
  gates[2].resolve();
  assert.deepEqual((await a).map(row => row.mint), ["c", "a"]);
  assert.deepEqual((await b).map(row => row.mint), ["c", "b"]);
  assert.deepEqual((await c).map(row => row.mint), ["a", "d", "e"]);
});

test("confirmed omission is cached; invalid, absent, or failed batch rows are retryable", async () => {
  let clock = 100;
  let calls = 0;
  const cache = createMarketObservationCache({
    scope, policy: { ...marketObservationPolicies.price, omissionMs: 20 },
    now: () => clock,
    load: async mints => {
      calls++;
      const response = new Map<string, MarketBatchEntry<string>>();
      if (mints.includes("present")) response.set("present", observed("1", clock));
      if (mints.includes("omitted")) response.set("omitted", { kind: "omitted" });
      if (mints.includes("invalid")) response.set("invalid", observed("1", clock + 1));
      return response;
    },
  });
  const results = await cache.read(["present", "omitted", "absent", "invalid"]);
  assert.deepEqual(results.map(row => row.status), ["fresh", "unavailable", "unavailable", "unavailable"]);
  assert.deepEqual(results.slice(1), [
    { mint: "omitted", status: "unavailable", reason: "omitted", retrievedAt: 100 },
    { mint: "absent", status: "unavailable", reason: "provider" },
    { mint: "invalid", status: "unavailable", reason: "provider" },
  ]);
  clock = 119;
  await cache.read(["omitted"]);
  assert.equal(calls, 1);
  await cache.read(["absent", "invalid"]);
  assert.equal(calls, 2);
  clock = 120;
  await cache.read(["omitted"]);
  assert.equal(calls, 3);
});

test("recency is independent from retrieval, with bounded stale fallback and unchanged timestamps after failures", async () => {
  let clock = 100;
  let calls = 0;
  let failed = false;
  const value = observed("last-good", 100, 85, 100);
  const cache = createMarketObservationCache({
    scope, policy: { ...marketObservationPolicies.price, freshMs: 20, staleMs: 60 },
    now: () => clock,
    load: async () => {
      calls++;
      if (failed) throw new Error("fixture failure");
      return new Map([["mint", value]]);
    },
  });
  assert.equal((await cache.read(["mint"]))[0].status, "fresh");
  clock = 105;
  assert.deepEqual((await cache.read(["mint"]))[0], { mint: "mint", status: "stale", observation: value });
  assert.equal(calls, 1, "recent retrieval prevents repeated refetches of an old observation");
  failed = true;
  clock = 120;
  assert.deepEqual((await cache.read(["mint"]))[0], { mint: "mint", status: "stale", observation: value });
  assert.equal(calls, 2);
  clock = 145;
  assert.deepEqual((await cache.read(["mint"]))[0], { mint: "mint", status: "unavailable", reason: "expired" });
});

test("a newer retrieval cannot replace a newer provider observation, including through an intervening omission", async () => {
  let clock = 100;
  let row: MarketBatchEntry<string> = observed("new", 100, null, 901);
  const cache = createMarketObservationCache({
    scope, policy: { ...marketObservationPolicies.price, freshMs: 10, staleMs: 50, omissionMs: 5 },
    now: () => clock,
    load: async () => new Map([["mint", row]]),
  });
  await cache.read(["mint"]);
  clock = 111;
  row = observed("late", 111, null, 900);
  assert.deepEqual((await cache.read(["mint"]))[0], {
    mint: "mint", status: "stale", observation: observed("new", 100, null, 901),
  });
  clock = 116;
  row = { kind: "omitted" };
  assert.deepEqual((await cache.read(["mint"]))[0], { mint: "mint", status: "unavailable", reason: "omitted", retrievedAt: 116 });
  clock = 122;
  row = observed("late", 122, null, 900);
  assert.deepEqual((await cache.read(["mint"]))[0], { mint: "mint", status: "unavailable", reason: "provider" });
  row = observed("next", 122, null, 902);
  assert.equal((await cache.read(["mint"]))[0].status, "fresh");
});

test("cancelling one observer keeps overlapping work; cancelling everyone aborts and does not poison the cache", async () => {
  const requests: { signal: AbortSignal; release: () => void }[] = [];
  const cache = createMarketObservationCache({
    scope, policy: marketObservationPolicies.price, now: () => 100,
    load: async (mints, signal) => {
      const gate = Promise.withResolvers<void>();
      requests.push({ signal, release: gate.resolve });
      signal.addEventListener("abort", () => gate.resolve(), { once: true });
      await gate.promise;
      return new Map(mints.map(mint => [mint, observed("1", 100)]));
    },
  });
  const first = new AbortController();
  const a = cache.read(["a"], first.signal);
  const b = cache.read(["a", "b"]);
  await setImmediate();
  first.abort();
  await assert.rejects(a, { name: "AbortError" });
  assert.equal(requests[0].signal.aborted, false);
  requests[0].release();
  assert.equal((await b).length, 2);

  const last = new AbortController();
  const c = cache.read(["c"], last.signal);
  await setImmediate();
  last.abort();
  await assert.rejects(c, { name: "AbortError" });
  assert.equal(requests[1].signal.aborted, true);
  const retry = cache.read(["c"]);
  await setImmediate();
  requests[2].release();
  assert.equal((await retry)[0].status, "fresh");
});

test("entry and pending limits prevent an unbounded queue", async () => {
  let calls = 0;
  const cache = createMarketObservationCache({
    scope, policy: { ...marketObservationPolicies.price, maxEntries: 2, batchSize: 2 }, now: () => 100,
    load: async mints => {
      calls++;
      return new Map(mints.map(mint => [mint, observed("1", 100)]));
    },
  });
  assert.deepEqual((await cache.read(["a", "b", "c"])).at(-1), { mint: "c", status: "unavailable", reason: "capacity" });
  await cache.read(["a"]);
  assert.equal(calls, 1);
  await cache.read(["c"]);
  assert.equal(calls, 2);
  await cache.read(["b"]);
  assert.equal(calls, 3, "least recently used entry was evicted");
});


test("a projected omission keeps its source retrieval time", async () => {
  let clock = 100;
  let calls = 0;
  const cache = createMarketObservationCache({
    scope, policy: { ...marketObservationPolicies.price, omissionMs: 20 },
    now: () => clock,
    load: async () => { calls++; return new Map([["mint", { kind: "omitted", retrievedAt: 90 }]]); },
  });
  assert.deepEqual((await cache.read(["mint"]))[0], { mint: "mint", status: "unavailable", reason: "omitted", retrievedAt: 90 });
  clock = 109;
  await cache.read(["mint"]);
  assert.equal(calls, 1);
  clock = 110;
  assert.deepEqual((await cache.read(["mint"]))[0], { mint: "mint", status: "unavailable", reason: "provider" });
  assert.equal(calls, 2);
});

test("a projected replay cannot resurrect data retrieved before the latest confirmed omission", async () => {
  let clock = 100;
  let row: MarketBatchEntry<string> = observed("first", 100, null, 1);
  const cache = createMarketObservationCache({
    scope, policy: { ...marketObservationPolicies.price, freshMs: 10, staleMs: 50, omissionMs: 5 },
    now: () => clock,
    load: async () => new Map([["mint", row]]),
  });
  await cache.read(["mint"]);
  clock = 120;
  row = { kind: "omitted", retrievedAt: 120 };
  assert.deepEqual((await cache.read(["mint"]))[0], { mint: "mint", status: "unavailable", reason: "omitted", retrievedAt: 120 });
  clock = 119;
  assert.deepEqual((await cache.read(["mint"]))[0], { mint: "mint", status: "unavailable", reason: "provider" });
  clock = 125;
  row = observed("replay", 116, null, 2);
  assert.deepEqual((await cache.read(["mint"]))[0], { mint: "mint", status: "unavailable", reason: "provider" });
  row = observed("current", 125, null, 3);
  assert.equal((await cache.read(["mint"]))[0].status, "fresh");
});
