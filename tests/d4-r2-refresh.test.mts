import assert from "node:assert/strict";
import test from "node:test";
import { focusManager, QueryClient, QueryObserver } from "@tanstack/react-query";
import { associationOptions, catchUpPortfolio, portfolioOptions, portfolioRefreshDue, portfolioRefreshMs, portfolioRoute, refreshAfterSettlement, refreshPortfolio } from "../lib/data/portfolio.mts";
import { clearPrivateQueries, marketAssetOptions, marketDataOptions, RequestRateLimited } from "../lib/data/queries.mts";
import type { Portfolio } from "../lib/portfolio/holdings.mts";
import { createCoinGeckoAdapter } from "../lib/market-data/coingecko/adapter.mts";
import { verifiedAssets } from "../lib/market-data/verified-assets.mts";

const snapshot: Portfolio = {
  cluster: "mainnet", status: "fresh", walletCount: 1, associatedWallets: ["fixture-wallet"], positions: [],
  fundsStatus: "fresh", positionsStatus: "fresh", fetchedAt: 100, indexedAt: 95,
};

test("portfolio is session-owned and deduplicated, wallet association remains available during indexer failure", async t => {
  const client = new QueryClient();
  const differentSession = new QueryClient();
  const requests: string[] = [];
  let offline = false;
  client.mount();
  t.after(() => { clearPrivateQueries(client); client.unmount(); focusManager.setFocused(undefined); });
  t.mock.method(globalThis, "fetch", async (url: string) => {
    requests.push(url);
    if (url.includes("association")) return Response.json({ associatedWallets: ["fixture-wallet"], associationVerifiedAt: 200 });
    return offline ? new Response(null, { status: 503 }) : Response.json(snapshot);
  });
  await Promise.all([refreshPortfolio(client), refreshPortfolio(client), client.fetchQuery(portfolioOptions)]);
  assert.deepEqual(requests, ["/api/portfolio"]);
  assert.equal(differentSession.getQueryData(portfolioOptions.queryKey), undefined);
  const portfolio = new QueryObserver(client, portfolioOptions);
  const stop = portfolio.subscribe(() => {});
  focusManager.setFocused(false);
  focusManager.setFocused(true);
  stop();
  assert.equal(requests.length, 1);
  assert.equal(portfolioRoute("/assets/aaplx"), false);
  assert.equal(portfolioRoute("/discover"), false);
  for (const path of ["/", "/portfolio"]) assert.equal(portfolioRoute(path), true);
  assert.equal(portfolioRefreshDue(100, 100 + portfolioRefreshMs - 1), false);
  assert.equal(portfolioRefreshDue(100, 100 + portfolioRefreshMs), true);
  offline = true;
  await assert.rejects(refreshPortfolio(client));
  assert.equal(client.getQueryData(portfolioOptions.queryKey)?.indexedAt, 95);
  assert.deepEqual((await client.fetchQuery(associationOptions)).associatedWallets, ["fixture-wallet"]);
  assert.deepEqual(requests, ["/api/portfolio", "/api/portfolio", "/api/portfolio?view=association"]);
});

test("settlement catch-up uses the provider observation, stops on fresh evidence, and stays bounded", async () => {
  const delays: number[] = [];
  let calls = 0;
  const signal = new AbortController().signal;
  const wait = async (delay: number) => { delays.push(delay); };
  await catchUpPortfolio(async () => ({ ...snapshot, indexedAt: ++calls === 3 ? 105 : 95 }), 100, signal, wait);
  assert.equal(calls, 3);
  assert.deepEqual(delays, [4000, 12000]);
  calls = 0;
  delays.length = 0;
  await catchUpPortfolio(async () => { calls++; return snapshot; }, 100, signal, wait);
  assert.equal(calls, 4);
  assert.deepEqual(delays, [4000, 12000, 30000]);
  await catchUpPortfolio(async () => { throw new RequestRateLimited(99_000); }, 100, signal, async () => assert.fail("retry before Retry-After"));
  const cancel = new AbortController();
  calls = 0;
  await catchUpPortfolio(async () => { calls++; return snapshot; }, 100, cancel.signal, async () => cancel.abort());
  assert.equal(calls, 1);
});

test("duplicate finalized responses share one refresh and discard work when the private session closes", async t => {
  const client = new QueryClient();
  let calls = 0;
  t.after(() => clearPrivateQueries(client));
  t.mock.method(globalThis, "fetch", async () => { calls++; return Response.json(snapshot); });
  await Promise.all([refreshAfterSettlement(client, "op", 95), refreshAfterSettlement(client, "op", 95)]);
  await refreshAfterSettlement(client, "op", 95);
  assert.equal(calls, 1);
  clearPrivateQueries(client);
  assert.equal(client.getQueryData(portfolioOptions.queryKey), undefined);
});

test("catalog cache is shared across mounts and targeted prices batch and update the catalog in place", async t => {
  const client = new QueryClient();
  t.after(() => clearPrivateQueries(client));
  t.mock.method(Date, "now", () => clock);
  let clock = 10_000;
  const external: URL[] = [];
  const internal: URL[] = [];
  const assets = verifiedAssets;
  const adapter = createCoinGeckoAdapter({ now: () => clock, fetcher: async input => {
    const url = new URL(String(input));
    external.push(url);
    if (url.pathname.endsWith("/coins/markets")) {
      const requested = url.searchParams.get("ids")?.split(",");
      return Response.json(assets.filter(asset => !requested || requested.includes(asset.coinGeckoId)).map(asset => ({
        id: asset.coinGeckoId, name: asset.name, current_price: String(clock), price_change_percentage_24h: "1", last_updated: new Date(clock).toISOString(),
      })));
    }
    if (url.pathname.endsWith("/rwas/markets")) return Response.json([]);
    return Response.json({ data: url.pathname.split("/").at(-1)!.split(",").map(mint => {
      const asset = assets.find(asset => asset.mint === mint)!;
      return { attributes: { address: mint, decimals: asset.decimals, coingecko_coin_id: asset.coinGeckoId, market_cap_usd: "40" } };
    }) });
  }});
  t.mock.method(globalThis, "fetch", async (input: string) => {
    const url = new URL(input, "https://fixture.invalid");
    internal.push(url);
    const ids = url.searchParams.getAll("asset");
    return Response.json(await adapter.getMarketData(ids.length ? ids : undefined));
  });
  // The adapter requires a credential before calling its injected transport.
  const variable = process.env.DEBRO_ENVIRONMENT === "gecko-mainnet" ? "DEBRO_CANARY_COINGECKO_API_KEY" : "COINGECKO_API_KEY";
  const previous = process.env[variable];
  process.env[variable] = "fixture-only";
  t.after(() => { if (previous === undefined) delete process.env[variable]; else process.env[variable] = previous; });

  await Promise.all([client.fetchQuery(marketDataOptions), client.fetchQuery(marketDataOptions)]);
  assert.equal(external.length, 9);
  await client.fetchQuery(marketDataOptions);
  const visit = (id: string) => {
    const query = new QueryObserver(client, marketAssetOptions(client, id));
    return query;
  };
  const warm = visit("aaplx").subscribe(() => {});
  warm();
  assert.equal(internal.length, 1);
  clock += 61_000;
  const a = visit("aaplx");
  const b = visit("spyx");
  const sa = a.subscribe(() => {});
  const sb = b.subscribe(() => {});
  await Promise.all([a.refetch({ cancelRefetch: false }), b.refetch({ cancelRefetch: false })]);
  sa();
  sb();
  assert.equal(internal.length, 2);
  assert.deepEqual(internal[1].searchParams.getAll("asset"), ["aaplx", "spyx"]);
  assert.equal(external.length, 10);
  assert.deepEqual(external[9].searchParams.get("ids")?.split(",").sort(),
    assets.filter(asset => ["aaplx", "spyx"].includes(asset.assetId)).map(asset => asset.coinGeckoId).sort());
  assert.equal(client.getQueryState(marketDataOptions.queryKey)?.dataUpdatedAt, 10_000);
  const updated = client.getQueryData(marketDataOptions.queryKey)?.assets.find(asset => asset.assetId === "aaplx");
  assert.equal(updated?.indicativePriceUsd, "71000");
  assert.equal(updated?.metadataRetrievedAt, 10_000);
  const revisit = visit("aaplx").subscribe(() => {});
  revisit();
  assert.equal(internal.length, 2);
});
