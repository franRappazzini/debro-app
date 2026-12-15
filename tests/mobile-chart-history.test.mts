import assert from "node:assert/strict";
import test from "node:test";
import { RateLimited } from "../lib/market-data/coingecko/client.mts";
import {
  chartCacheTtlMs,
  createChartHistoryHandler,
  maxChartPoints,
  normalizeChartResponse,
  parseChartQuery,
} from "../lib/market-data/chart-history.mts";
import { verifiedAssets } from "../lib/market-data/verified-assets.mts";

const asset = verifiedAssets.find((candidate) => candidate.assetId === "aaplx")!;
const identity = { userId: "did:privy:fixture", sessionId: "session", expiresAt: 2_000_000_000 };
const now = 1_796_212_800_000;
const series = [
  [now - 2 * 86_400_000, 100],
  [now - 86_400_000, 101.5],
  [now - 60_000, 102.25],
];

test("chart query accepts only a verified asset, bounded range and exact parameters", () => {
  assert.equal(parseChartQuery(new URLSearchParams("asset=aaplx&days=7"))?.asset.mint, asset.mint);
  for (const query of [
    "asset=unknown&days=7",
    "asset=aaplx&days=2",
    "asset=aaplx&days=7&extra=1",
    "asset=aaplx",
    "asset=aaplx&days=07",
  ])
    assert.equal(parseChartQuery(new URLSearchParams(query)), null);
});

test("chart prices stay ordered, positive, bounded and recent", () => {
  assert.deepEqual(normalizeChartResponse({ prices: series }, 7, now), series);
  for (const raw of [
    { prices: [[now, 1]] },
    { prices: [[now, 1], [now, 2]] },
    { prices: [[now - 1000, 1], [now - 2000, 2]] },
    { prices: [[now - 1000, 0], [now, 2]] },
    { prices: [[now - 1000, 1], [now + 600_000, 2]] },
    { prices: [[now - 10 * 86_400_000, 1], [now, 2]] },
    { prices: [[now - 1000, 1], [now, Number.NaN]] },
    { prices: [[now - 1000, 1], [now, 2], [now, 3]] },
    {},
  ])
    assert.equal(normalizeChartResponse(raw, 7, now), null, JSON.stringify(raw));
  const many = Array.from({ length: maxChartPoints + 50 }, (_, i) => [now - (maxChartPoints + 50 - i) * 1000, i + 1]);
  const bounded = normalizeChartResponse({ prices: many }, 7, now)!;
  assert.equal(bounded.length, maxChartPoints);
  assert.deepEqual(bounded[0], many[0]);
  assert.deepEqual(bounded.at(-1), many.at(-1));
});

test("history requires authentication, respects rate limits and validates requests", async () => {
  let fetches = 0;
  const handle = createChartHistoryHandler({
    configured: () => true,
    verify: async (token) => (token === "valid" ? identity : null),
    fetchChart: async () => {
      fetches++;
      return { prices: series };
    },
    now: () => now,
  });
  const request = (query: string) => new Request(`http://fixture/api/assets/history?${query}`);
  assert.equal((await handle(request("asset=aaplx&days=7"), undefined)).status, 401);
  assert.equal((await handle(request("asset=aaplx&days=7"), "invalid")).status, 401);
  assert.equal((await handle(request("asset=unknown&days=7"), "valid")).status, 400);
  assert.equal(fetches, 0);
  const response = await handle(request("asset=aaplx&days=7"), "valid");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Cache-Control"), "private, no-store, max-age=0");
  const body = await response.json();
  assert.equal(body.source, "CoinGecko");
  assert.equal(body.assetId, "aaplx");
  assert.equal(body.mint, asset.mint);
  assert.equal(body.network, "solana-mainnet");
  assert.equal(body.days, 7);
  assert.deepEqual(body.prices, series);
  assert.equal(fetches, 1);
  assert.equal((await handle(request("asset=aaplx&days=1"), "valid")).status, 200);
  assert.equal(fetches, 2);
});

test("history cache is bounded and isolates assets, ranges and rate limits", async () => {
  let fetches = 0;
  let clock = now;
  const handle = createChartHistoryHandler({
    configured: () => true,
    verify: async () => identity,
    fetchChart: async () => {
      fetches++;
      return { prices: series.map(([at, price]) => [at, price + fetches]) };
    },
    now: () => clock,
  });
  const request = (assetId: string, days: number) =>
    new Request(`http://fixture/api/assets/history?asset=${assetId}&days=${days}`);
  const first = await (await handle(request("aaplx", 7), "token")).json();
  const second = await (await handle(request("aaplx", 7), "token")).json();
  assert.deepEqual(first, second);
  assert.equal(fetches, 1);
  await handle(request("aaplx", 1), "token");
  assert.equal(fetches, 2);
  clock += chartCacheTtlMs(7) - 1;
  await handle(request("aaplx", 7), "token");
  assert.equal(fetches, 2);
  clock += 1;
  await handle(request("aaplx", 7), "token");
  assert.equal(fetches, 3);
});

test("history maps upstream rate limits and invalid data to safe failures", async () => {
  const limited = createChartHistoryHandler({
    configured: () => true,
    verify: async () => identity,
    fetchChart: async () => {
      throw new RateLimited("90");
    },
    now: () => now,
  });
  const response = await limited(new Request("http://fixture/api/assets/history?asset=aaplx&days=7"), "token");
  assert.equal(response.status, 429);
  assert.equal(response.headers.get("Retry-After"), "90");
  assert.deepEqual(await response.json(), { error: "rate_limited" });

  const invalid = createChartHistoryHandler({
    configured: () => true,
    verify: async () => identity,
    fetchChart: async () => ({ prices: [] }),
    now: () => now,
  });
  const failed = await invalid(new Request("http://fixture/api/assets/history?asset=aaplx&days=7"), "token");
  assert.equal(failed.status, 503);
  assert.deepEqual(await failed.json(), { error: "history_unavailable" });

  const noAuth = createChartHistoryHandler({
    configured: () => false,
    verify: async () => identity,
    fetchChart: async () => assert.fail("No upstream call when unconfigured"),
  });
  assert.equal((await noAuth(new Request("http://fixture/api/assets/history?asset=aaplx&days=7"), "token")).status, 503);
});
