import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { setImmediate as flush } from "node:timers/promises";
import postgres from "postgres";
import { createRefreshLoop } from "../lib/data/refresh-loop.mts";
import { marketPriceMs } from "../lib/market-data/contract.mts";
import { createJupiterMarketAdapters } from "../lib/market-data/jupiter/adapter.mts";
import { createJupiterOptionalGet } from "../lib/market-data/jupiter-optional-get.mts";
import { verifiedCatalog } from "../lib/market-data/verified-catalog.mts";
import { walletNetworks } from "../lib/portfolio/networks.mts";
import { SOL_FEE_MINT } from "../lib/transactions/jupiter-economics.mts";
import { postgresJupiterQuota } from "../lib/transactions/jupiter-postgres-quota.mts";
import { createJupiterCoordinator, localJupiterQuota } from "../lib/transactions/jupiter-request-coordinator.mts";
import { tokenPrograms } from "../lib/xstocks/catalog.mts";

const mainnet = walletNetworks.mainnet;
const identities = new Map([
  ...verifiedCatalog.map(({ mint, decimals, tokenProgram }) => [mint, { decimals, tokenProgram }] as const),
  [SOL_FEE_MINT, { decimals: 9, tokenProgram: tokenPrograms[0] }],
  [mainnet.usdcMint, { decimals: mainnet.usdcDecimals, tokenProgram: mainnet.usdcProgram }],
]);
const roster = [...identities.keys()];
const referenceMints = [SOL_FEE_MINT, mainnet.usdcMint];
const detailMint = verifiedCatalog.find(asset => asset.assetId === "aaplx")!.mint;
const pricePath = "/price/v3";
const tokensPath = "/tokens/v2/search";
type Call = { path: typeof pricePath | typeof tokensPath; mints: string[]; at: number };

function fixtureAdapter({
  coordinator, now, limited = false,
}: {
  coordinator: ReturnType<typeof createJupiterCoordinator>;
  now: () => number;
  limited?: boolean;
}) {
  const calls: Call[] = [];
  const get = createJupiterOptionalGet({
    coordinator,
    now,
    fetcher: async (input, init) => {
      const url = new URL(String(input));
      const path = url.pathname;
      assert.ok(path === pricePath || path === tokensPath);
      assert.equal(init?.method, "GET");
      const mints = url.searchParams.get(path === pricePath ? "ids" : "query")!.split(",");
      assert.ok(mints.every(mint => identities.has(mint)));
      calls.push({ path, mints, at: now() });
      if (limited) {
        return new Response(null, { status: 429, headers: { "Retry-After": "30", "X-RateLimit-Remaining": "0" } });
      }
      if (path === pricePath) {
        return Response.json(Object.fromEntries(mints.map(mint =>
          [mint, {
            usdPrice: 12.5, priceChange24h: -0.5, blockId: 300, decimals: identities.get(mint)!.decimals,
            createdAt: "2026-01-01T00:00:00Z", liquidity: 400,
          }],
        )));
      }
      return Response.json(mints.map(mint => ({
        id: mint, name: "Fixture asset", symbol: "FX", ...identities.get(mint), mcap: 100,
        fdv: 200, liquidity: 300, stats24h: { numBuys: 1, numSells: 2, numTraders: 2 },
      })));
    },
  });
  const adapter = createJupiterMarketAdapters({
    get: (url, signal, parse) => get(url, { "x-api-key": "offline-fixture" }, signal, parse),
    now,
  });
  return { adapter, calls };
}

type Adapter = ReturnType<typeof createJupiterMarketAdapters>;
function readRoster(adapter: Adapter) {
  return Promise.all([adapter.price(roster), adapter.metadata(roster), adapter.statistics(roster)]);
}

function batches(calls: Call[], path: Call["path"]) {
  return calls.filter(call => call.path === path).map(call => call.mints.length).sort((a, b) => a - b);
}

test("foreground refresh model covers all 110 mints from minute 0 through 15 within its provider budget", async t => {
  const epoch = Date.UTC(2026, 11, 16, 18);
  let clock = epoch;
  const now = () => clock;
  const { adapter, calls } = fixtureAdapter({
    coordinator: createJupiterCoordinator(localJupiterQuota(now), 30), now,
  });
  let dataUpdatedAt = 0;
  let visible = true;
  let active = true;
  let nextId = 0;
  const timers = new Map<number, { at: number; run: () => void }>();
  const refreshes: number[][] = [];
  const loop = createRefreshLoop({
    now, visible: () => visible, active: () => active, dataUpdatedAt: () => dataUpdatedAt,
    policy: { intervalMs: marketPriceMs, minBackoffMs: marketPriceMs, maxBackoffMs: 5 * 60_000 },
    refresh: async () => {
      const datasets = await readRoster(adapter);
      refreshes.push(datasets.map(rows => rows.filter(row => row.status === "fresh").length));
      dataUpdatedAt = now();
    },
    setTimer: (run, delay) => {
      const id = ++nextId;
      timers.set(id, { at: now() + delay, run });
      return id;
    },
    clearTimer: id => { timers.delete(id as number); },
  });
  t.after(() => loop.stop());

  assert.equal(roster.length, 110);
  loop.start();
  loop.wake();
  loop.wake();
  // Concurrent full and targeting callers share the first refresh in one instance.
  const [, firstDetail, firstReference] = await Promise.all([
    adapter.price(roster), adapter.price([detailMint]), adapter.price(referenceMints),
  ]);
  await flush();
  assert.ok([...firstDetail, ...firstReference].every(row => row.status === "fresh"));
  assert.deepEqual(batches(calls, pricePath), [10, 50, 50]);
  assert.deepEqual(batches(calls, tokensPath), [10, 100]);

  clock = epoch + 1_000;
  loop.wake();
  loop.wake();
  await Promise.all([readRoster(adapter), adapter.price([detailMint]), adapter.price(referenceMints)]);
  assert.equal(calls.length, 5);

  for (let minute = 1; minute <= 15; minute++) {
    clock = epoch + minute * 60_000;
    assert.deepEqual([...timers.values()].map(timer => timer.at), [clock]);
    const [id, timer] = [...timers][0];
    timers.delete(id);
    timer.run();
    loop.wake();
    await flush();

    const minuteCalls = calls.filter(call => call.at === clock);
    assert.deepEqual(batches(minuteCalls, pricePath), [10, 50, 50]);
    assert.deepEqual(batches(minuteCalls, tokensPath), minute % 5 === 0 ? [10, 100] : []);
  }
  assert.deepEqual(refreshes, Array.from({ length: 16 }, () => [110, 110, 110]));
  assert.equal(batches(calls, pricePath).length, 48);
  assert.equal(batches(calls, tokensPath).length, 8);

  visible = false;
  loop.wake();
  clock += 15 * 60_000;
  loop.wake();
  await flush();
  assert.equal(timers.size, 0);
  assert.equal(calls.length, 56);

  active = false;
  visible = true;
  loop.wake();
  clock += 15 * 60_000;
  loop.wake();
  await flush();
  assert.equal(timers.size, 0);
  assert.equal(calls.length, 56);
  t.diagnostic("Cold: 3 Price + 2 Tokens. Concurrent/warm callers: +0. Minutes 0–15: 48 Price + 8 Tokens. Hidden and idle: +0.");
});

const socket = process.env.DEBRO_TEST_POSTGRES_SOCKET;
test("independent market caches share PostgreSQL capacity, interactive reserve and 429 cooldown", {
  skip: socket ? false : "Run bash scripts/check-transaction-postgres.sh tests/web-market-migration-budget.test.mts",
}, async t => {
  // Only the locally created socket passed by the disposable test runner is accepted.
  assert.match(socket!, /^\/tmp\/debro-tx-pg\.[a-zA-Z0-9]{8}$/u);
  const connect = () => postgres({
    host: socket, port: 5432, database: "debro_execution_fixture", user: "debro_fixture",
    password: "", ssl: false, max: 1, onnotice() {},
  });
  const connections = [connect(), connect()];
  t.after(async () => { await Promise.all(connections.map(sql => sql.end())); });
  await connections[0]`CREATE SCHEMA debro_transactions`;
  await connections[0].unsafe(await readFile(new URL("../db/migrations/0007_jupiter_main_quota.sql", import.meta.url), "utf8"));
  const coordinators = (scope: string, capacity: number) =>
    connections.map(sql => createJupiterCoordinator(postgresJupiterQuota(sql, scope), capacity));

  await t.test("each cold instance requests its own observations, and warm reads add zero", async t => {
    const instances = coordinators("migration-budget:cold", 20)
      .map(coordinator => fixtureAdapter({ coordinator, now: Date.now }));
    const results = await Promise.all(instances.map(({ adapter }) => readRoster(adapter)));
    assert.ok(results.flat(2).every(row => row.status === "fresh"));
    for (const { calls } of instances) {
      assert.deepEqual(batches(calls, pricePath), [10, 50, 50]);
      assert.deepEqual(batches(calls, tokensPath), [10, 100]);
    }
    await Promise.all(instances.map(({ adapter }) => readRoster(adapter)));
    assert.equal(instances.flatMap(({ calls }) => calls).length, 10);
    t.diagnostic("Two cold instances: 6 Price + 4 Tokens. Both warm: +0.");
  });

  await t.test("shared quota admits four of six cold Price batches and reserves one interactive slot", async t => {
    const quota = coordinators("migration-budget:reserve", 5);
    const instances = quota.map(coordinator => fixtureAdapter({ coordinator, now: Date.now }));
    const results = await Promise.all(instances.map(({ adapter }) => adapter.price(roster)));
    assert.equal(instances.flatMap(({ calls }) => calls).length, 4);
    assert.ok(results.every(rows => rows.some(row => row.status === "fresh")));
    assert.equal(results.flat().filter(row => row.status === "fresh").length,
      instances.flatMap(({ calls }) => calls).reduce((sum, call) => sum + call.mints.length, 0));
    const signal = new AbortController().signal;
    assert.equal(await quota[1].acquire("fixture-interactive", false, signal), null);
    await quota[1].release("fixture-interactive");
    assert.ok(await quota[0].acquire("fixture-next-interactive", false, signal));
    t.diagnostic("Optional Price batches: 6 attempted, 4 dispatched. One interactive admitted, a second deferred.");
  });

  await t.test("a 429 from one cold adapter blocks the other instance before dispatch", async t => {
    const quota = coordinators("migration-budget:cooldown", 5);
    const limited = fixtureAdapter({ coordinator: quota[0], now: Date.now, limited: true });
    const other = fixtureAdapter({ coordinator: quota[1], now: Date.now });
    assert.equal((await limited.adapter.price([detailMint]))[0].status, "unavailable");
    assert.equal(limited.calls.length, 1);
    const before = Date.now();
    assert.equal((await other.adapter.price(referenceMints))[0].status, "unavailable");
    assert.equal(other.calls.length, 0);
    const deferred = await quota[1].acquire("fixture-during-provider-cooldown", false, new AbortController().signal);
    assert.ok(deferred && deferred.retryAt > before + 25_000, "The persisted Retry-After must reach the other connection");
    t.diagnostic("One provider 429. The other instance made 0 provider calls during the shared cooldown.");
  });
});
