import assert from "node:assert/strict";
import test from "node:test";
import { focusManager, QueryClient, QueryObserver } from "@tanstack/react-query";
import { associationOptions, portfolioOptions, refreshAfterSettlement, refreshPortfolio, selectedPortfolioOptions } from "../lib/data/portfolio.mts";
import { clearPrivateQueries, marketAssetOptions, marketDataOptions, refreshMarketData, wakesMarketRefresh } from "../lib/data/queries.mts";
import { portfolioState } from "../lib/portfolio/view.mts";
import type { Portfolio } from "../lib/portfolio/holdings.mts";
import type { MarketAsset, MarketDataResult } from "../lib/market-data/contract.mts";
import { mainnetAssociationFresh } from "../lib/portfolio/funding-preview.mts";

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
  offline = true;
  await assert.rejects(refreshPortfolio(client));
  assert.equal(client.getQueryData(portfolioOptions.queryKey)?.indexedAt, 95);
  assert.deepEqual((await client.fetchQuery(associationOptions)).associatedWallets, ["fixture-wallet"]);
  assert.deepEqual(requests, ["/api/portfolio", "/api/portfolio", "/api/portfolio?view=association"]);
});

test("the uncached Mainnet association request measures freshness from its start on the client clock", async t => {
  const client = new QueryClient();
  t.after(() => clearPrivateQueries(client));
  let now = 1_000;
  t.mock.method(Date, "now", () => now);
  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    assert.equal(url, "/api/portfolio?view=association");
    assert.equal(options.credentials, "same-origin");
    assert.equal(options.cache, "no-store");
    now += 200;
    return Response.json({ network: "mainnet", sessionScope: "fixture", mainnetFunding: true, mainnetWithdraw: false,
      associatedWallets: ["fixture-wallet"], associationVerifiedAt: 31_000, expiresAt: 32 });
  });
  const association = await client.fetchQuery({ ...associationOptions, staleTime: 0 });
  assert.equal(mainnetAssociationFresh(association, "fixture", now), true);
  assert.equal(mainnetAssociationFresh(association, "fixture", 2_000), false);
});

test("duplicate finalized responses share one refresh and discard work when the private session closes", async t => {
  const client = new QueryClient();
  let calls = 0;
  t.after(() => clearPrivateQueries(client));
  const key = selectedPortfolioOptions("fixture-wallet").queryKey;
  client.setQueryData(key, snapshot);
  const observed = { ...snapshot, observationSlots: { sol: "95", tokenPrograms: { token: "95" } } };
  t.mock.method(globalThis, "fetch", async (url: string) => { calls++; assert.equal(url, "/api/portfolio?wallet=fixture-wallet&minSlot=95"); return Response.json(observed); });
  await Promise.all([refreshAfterSettlement(client, "op", "95", "fixture-wallet"), refreshAfterSettlement(client, "op", "95", "fixture-wallet")]);
  await refreshAfterSettlement(client, "op", "95", "fixture-wallet");
  assert.equal(calls, 1);
  clearPrivateQueries(client);
  assert.equal(client.getQueryData(key), undefined);
});

test("a settlement fallback warns immediately and waits for an RPC snapshot at the finalized slot", async t => {
  const client = new QueryClient();
  t.after(() => clearPrivateQueries(client));
  const now = 125_000;
  const key = selectedPortfolioOptions("fixture-wallet").queryKey;
  const cached = { ...snapshot, fetchedAt: 1_000, indexedAt: undefined,
    walletBalances: [{ address: "fixture-wallet", solLamports: "1", usdcTotalAtoms: "1", usdcAvailableAtoms: "1" }],
    observationSlots: { sol: "10", tokenPrograms: { token: "10" } } };
  client.setQueryData(key, cached);
  let finish!: (value: Response) => void;
  t.mock.method(globalThis, "fetch", () => new Promise<Response>(resolve => { finish = resolve; }));
  assert.equal(portfolioState(client.getQueryData(key), false, now), "empty");
  const refresh = refreshAfterSettlement(client, "new-settlement", "11", "fixture-wallet");
  assert.equal(portfolioState(client.getQueryData(key), false, now), "stale");
  finish(Response.json({ ...cached, fetchedAt: now, observationSlots: { sol: "11", tokenPrograms: { token: "11" } } }));
  await refresh;
  assert.equal(portfolioState(client.getQueryData(key), false, now), "empty");
  assert.equal(client.getQueryData(key)?.observationSlots?.sol, "11");
  await refreshAfterSettlement(client, "new-settlement", "11", "fixture-wallet");
  assert.equal(portfolioState(client.getQueryData(key), false, now), "empty");
});

test("a late fallback cannot write into a new private session", async t => {
  const client = new QueryClient(), wallet = "fixture-wallet", key = selectedPortfolioOptions(wallet).queryKey;
  client.setQueryData(key, snapshot);
  let finish!: (response: Response) => void;
  t.mock.method(globalThis, "fetch", () => new Promise<Response>(resolve => { finish = resolve; }));
  const pending = refreshAfterSettlement(client, "old", "11", wallet);
  clearPrivateQueries(client);
  const replacement = { ...snapshot, fetchedAt: 900 };
  client.setQueryData(key, replacement);
  finish(Response.json({ ...snapshot, fetchedAt: 500 }));
  await pending;
  assert.equal(client.getQueryData(key), replacement);
});

test("the coordinated market refresh joins in-flight work across mounted consumers", async t => {
  const client = new QueryClient();
  t.after(() => clearPrivateQueries(client));
  let requests = 0;
  t.mock.method(globalThis, "fetch", async () => {
    requests++;
    await new Promise(resolve => setTimeout(resolve, 5));
    return Response.json({ assets: [], retrievedAt: 1 });
  });
  const observers = [new QueryObserver(client, marketDataOptions), new QueryObserver(client, marketDataOptions)];
  const stops = observers.map(observer => observer.subscribe(() => {}));
  await Promise.all([refreshMarketData(client), refreshMarketData(client)]);
  assert.equal(requests, 1);
  for (const stop of stops) stop();
});

test("an enabled flip on an already mounted market observer wakes the refresh owner", async t => {
  const client = new QueryClient();
  t.after(() => clearPrivateQueries(client));
  const observer = new QueryObserver(client, { ...marketDataOptions, enabled: false });
  const stop = observer.subscribe(() => {});
  const events: { type: string; query: { queryKey: readonly unknown[] } }[] = [];
  const unsubscribe = client.getQueryCache().subscribe(event => events.push({ type: event.type, query: { queryKey: event.query.queryKey } }));
  observer.setOptions({ ...marketDataOptions, enabled: true, queryFn: async () => ({ assets: [], retrievedAt: 1 }) });
  unsubscribe();
  stop();
  const updated = events.find(event => event.type === "observerOptionsUpdated");
  assert.ok(updated, "enabled flip emits observerOptionsUpdated");
  assert.equal(wakesMarketRefresh(updated!), true);
  assert.equal(wakesMarketRefresh({ type: "observerOptionsUpdated", query: { queryKey: ["private", "portfolio"] } }), false);
  assert.equal(wakesMarketRefresh({ type: "updated", query: { queryKey: ["private", "market-data"] } }), false);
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

test("catalog and detail caches agree when responses contain out-of-order provider observations", async t => {
  const client = new QueryClient();
  t.after(() => clearPrivateQueries(client));
  let clock = 110_000;
  t.mock.method(Date, "now", () => clock);
  const apple = verifiedAssets.find(asset => asset.assetId === "aaplx")!;
  const market = (price: string, observedAt: number, priceRetrievedAt = clock): MarketDataResult => ({
    retrievedAt: clock,
    assets: [{
      assetId: apple.assetId, mint: apple.mint, network: "solana-mainnet", symbol: apple.symbol, name: apple.name,
      classification: apple.classification, imageUrl: null, indicativePriceUsd: price, change24hPercent: price,
      volume24hUsd: null, marketCapUsd: null, liquidityUsd: null, fullyDilutedValuationUsd: null,
      retrievedAt: priceRetrievedAt, providerTimestamp: new Date(observedAt).toISOString(),
      providerTimestampSource: "coin_last_updated", priceScope: "individual_xstock",
      metadataRetrievedAt: priceRetrievedAt, priceRetrievedAt, statisticsRetrievedAt: null,
      availability: "partial", freshness: "fresh", priceFreshness: "fresh", metadataFreshness: "fresh",
      statisticsFreshness: "unavailable", priceUnitCompatibility: "unverified", eligibleForValuation: false,
    }],
  });
  let catalog = market("120", 100_000);
  let detail = market("110", 90_000);
  t.mock.method(globalThis, "fetch", async (url: string) => Response.json(url.includes("?asset=") ? detail : catalog));
  await client.fetchQuery(marketDataOptions);
  clock += 61_000;
  detail = market("110", 90_000);
  const key = () => marketAssetOptions(client, apple.assetId);
  const [retained] = (await client.fetchQuery({ ...key(), staleTime: 0 })).assets;
  assert.equal(retained.indicativePriceUsd, "120");
  assert.equal(retained.priceRetrievedAt, 110_000);
  assert.equal(retained.providerTimestamp, new Date(100_000).toISOString());

  // The catalog can carry a more recent provider observation from an earlier
  // retrieval, for example when an instance serves a cached response.
  clock += 61_000;
  detail = market("121", 120_000);
  await client.fetchQuery({ ...key(), staleTime: 0 });
  clock += 61_000;
  catalog = market("122", 130_000, 170_000);
  assert.equal((await client.fetchQuery(marketDataOptions)).assets[0].indicativePriceUsd, "122");
  assert.equal(client.getQueryData(key().queryKey)?.assets[0].indicativePriceUsd, "122");
  assert.equal(client.getQueryData(key().queryKey)?.assets[0].priceRetrievedAt, 170_000);

  clock += 61_000;
  const rwa = market("140", 80_000);
  catalog = { ...rwa, assets: [{ ...rwa.assets[0], priceScope: "aggregated_rwa", providerTimestampSource: "rwa_tokenized_last_updated" }] };
  assert.equal((await client.fetchQuery(marketDataOptions)).assets[0].priceScope, "aggregated_rwa");
  assert.equal(client.getQueryData(key().queryKey)?.assets[0].indicativePriceUsd, "140");
});

test("market asset options keep stable identities across renders", async t => {
  const client = new QueryClient();
  t.after(() => clearPrivateQueries(client));
  const first = marketAssetOptions(client, "aaplx");
  const second = marketAssetOptions(client, "aaplx");
  assert.equal(first, second);
  assert.equal(first.queryKey, second.queryKey);
  assert.equal(first.queryFn, second.queryFn);
  assert.equal(first.staleTime, second.staleTime);
  assert.notEqual(marketAssetOptions(client, "spyx"), first);
  // A closed private session cannot seed a recovered one with pre-clear data.
  clearPrivateQueries(client);
  assert.notEqual(marketAssetOptions(client, "aaplx"), first);
});

test("a targeted refresh without a sparkline preserves the Discover series, including out-of-order responses", async t => {
  const client = new QueryClient();
  t.after(() => clearPrivateQueries(client));
  let clock = 100_000;
  t.mock.method(Date, "now", () => clock);
  const apple = verifiedAssets.find(asset => asset.assetId === "aaplx")!;
  const observation = (overrides: Partial<MarketAsset>): MarketAsset => ({
    assetId: apple.assetId, mint: apple.mint, network: "solana-mainnet", symbol: apple.symbol, name: apple.name,
    classification: apple.classification, imageUrl: null, indicativePriceUsd: "120", change24hPercent: "1",
    volume24hUsd: null, marketCapUsd: null, liquidityUsd: null, fullyDilutedValuationUsd: null,
    retrievedAt: clock, providerTimestamp: new Date(100_000).toISOString(), providerTimestampSource: "coin_last_updated",
    priceScope: "individual_xstock", metadataRetrievedAt: clock, priceRetrievedAt: clock, statisticsRetrievedAt: null,
    availability: "partial", freshness: "fresh", priceFreshness: "fresh", metadataFreshness: "fresh",
    statisticsFreshness: "unavailable", priceUnitCompatibility: "unverified", eligibleForValuation: false,
    ...overrides,
  });
  const result = (asset: MarketAsset): MarketDataResult => ({ retrievedAt: clock, assets: [asset] });
  // Discover loads the catalog with a valid series.
  const catalog = result(observation({ sparkline7d: [1, 2, 3], sparklineRetrievedAt: 100_000 }));
  // A targeted refresh omits the series (sparkline=false) but observes a newer price.
  let detail = result(observation({ indicativePriceUsd: "121", providerTimestamp: new Date(110_000).toISOString(), sparkline7d: undefined, sparklineRetrievedAt: null }));
  t.mock.method(globalThis, "fetch", async (url: string) => Response.json(url.includes("?asset=") ? detail : catalog));
  await client.fetchQuery(marketDataOptions);
  clock = 110_000;
  const key = () => marketAssetOptions(client, apple.assetId);
  await client.fetchQuery({ ...key(), staleTime: 0 });
  // Returning to Discover reads the shared catalog cache: price refreshed, series kept.
  const discovered = () => client.getQueryData<MarketDataResult>(marketDataOptions.queryKey)?.assets[0];
  assert.equal(discovered()?.indicativePriceUsd, "121");
  assert.deepEqual(discovered()?.sparkline7d, [1, 2, 3]);
  assert.equal(discovered()?.sparklineRetrievedAt, 100_000);

  // A later-retrieved but older provider observation cannot replace either.
  clock = 120_000;
  detail = result(observation({ indicativePriceUsd: "110", providerTimestamp: new Date(90_000).toISOString(), sparkline7d: [9, 9], sparklineRetrievedAt: 120_000 }));
  await client.fetchQuery({ ...key(), staleTime: 0 });
  assert.equal(discovered()?.indicativePriceUsd, "121");
  assert.deepEqual(discovered()?.sparkline7d, [1, 2, 3]);
  assert.equal(discovered()?.sparklineRetrievedAt, 100_000);

  // An explicitly unavailable series from a newer observation clears it.
  clock = 130_000;
  detail = result(observation({ indicativePriceUsd: "122", providerTimestamp: new Date(130_000).toISOString(), sparkline7d: null, sparklineRetrievedAt: 130_000 }));
  await client.fetchQuery({ ...key(), staleTime: 0 });
  assert.equal(discovered()?.indicativePriceUsd, "122");
  assert.equal(discovered()?.sparkline7d, null);
  // The timestamp records when the unavailability was observed, distinct from omitted.
  assert.equal(discovered()?.sparklineRetrievedAt, 130_000);
});
