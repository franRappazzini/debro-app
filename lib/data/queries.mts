import { queryOptions, QueryClient } from "@tanstack/react-query";
import { hasNewerMarketPrice, marketPriceMs, mergeMarketAsset, type MarketDataResult } from "../market-data/contract.mts";
import type { Catalog } from "../xstocks/catalog.mts";

export class SessionRejected extends Error {}
export class RequestRateLimited extends Error {
  readonly until: number;
  constructor(until: number) { super("Request rate limited"); this.until = until; }
}
export async function privateJson(url: string, signal: AbortSignal, headers?: HeadersInit) {
  const response = await fetch(url, { credentials: "same-origin", cache: "no-store", signal, headers });
  if (response.status === 401 || response.status === 403) throw new SessionRejected("Session rejected");
  if (response.status === 429) {
    const value = response.headers.get("retry-after");
    const now = Date.now();
    const expiry = value && /^\d+$/u.test(value) ? now + Number(value) * 1000 : Date.parse(value ?? "");
    throw new RequestRateLimited(Number.isFinite(expiry) ? Math.max(now + 1000, expiry) : now + 60_000);
  }
  if (!response.ok) throw new Error("Data unavailable");
  return response.json();
}
export const catalogOptions = queryOptions({
  queryKey: ["private", "catalog"],
  queryFn: async ({ signal }): Promise<Catalog> => privateJson("/api/assets/catalog", signal),
  staleTime: 60_000,
  gcTime: 30 * 60_000,
  retry: false,
});
// One options object per client and market asset, so observers keep stable
// option identities across renders (including the one-second display tick).
const marketAssetOptionCache = new WeakMap<QueryClient, Map<string, ReturnType<typeof marketAssetQueryOptions>>>();
// Cancel first: an old in-flight response must never repopulate a closed session.
export function clearPrivateQueries(client: QueryClient) {
  void client.cancelQueries();
  // A recovered session must not be seeded with pre-clear market observations.
  marketAssetOptionCache.delete(client);
  client.clear();
}

/** Shared catalog and per-asset refreshes belong to the authenticated QueryClient. */
const webMarketHeaders = { "x-debro-market-consumer": "web" };

export const marketDataOptions = queryOptions({
  queryKey: ["private", "market-data"],
  queryFn: async ({ signal, client }): Promise<MarketDataResult> => {
    const data: MarketDataResult = await privateJson("/api/assets/market-data?history=0", signal, webMarketHeaders);
    const previous = new Map(client.getQueryData<MarketDataResult>(marketDataOptions.queryKey)?.assets.map(asset => [asset.assetId, asset]));
    signal.throwIfAborted();
    return { ...data, assets: data.assets.map(asset => {
      const key = ["private", "market-asset", asset.assetId];
      const targeted = client.getQueryData<MarketDataResult>(key)?.assets[0];
      const merged = mergeMarketAsset(previous.get(asset.assetId), mergeMarketAsset(targeted, asset, data.retrievedAt), data.retrievedAt);
      if (targeted && (asset.provider === "jupiter" || targeted.provider !== asset.provider ||
          hasNewerMarketPrice(merged, targeted))) {
        client.setQueryData<MarketDataResult>(key, { ...data, assets: [merged] });
      }
      return merged;
    }) };
  },
  staleTime: marketPriceMs, gcTime: Infinity, retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false,
});

/**
 * Force the shared catalog observation. Concurrent callers join the same
 * in-flight request, and a caller never cancels another consumer's refresh.
 */
export function refreshMarketData(client: QueryClient) {
  return client.fetchQuery({ ...marketDataOptions, staleTime: 0 });
}

/**
 * Cache events that can change whether the single market refresh owner needs
 * to run. An already mounted observer can flip `enabled` without adding or
 * removing an observer, so option updates must wake the loop too.
 */
export function wakesMarketRefresh(event: { type: string; query: { queryKey: readonly unknown[] } }) {
  if (event.type !== "observerAdded" && event.type !== "observerRemoved" && event.type !== "observerOptionsUpdated") return false;
  return event.query.queryKey[0] === "private" &&
    (event.query.queryKey[1] === "market-data" || event.query.queryKey[1] === "market-asset");
}

type AssetRequest = { id: string; signal: AbortSignal; resolve: (value: MarketDataResult) => void; reject: (error: unknown) => void };
const assetRequests = new WeakMap<QueryClient, AssetRequest[]>();

async function loadMarketAssets(requests: AssetRequest[]) {
  const controller = new AbortController();
  const abort = () => { if (requests.every(request => request.signal.aborted)) controller.abort(); };
  for (const request of requests) request.signal.addEventListener("abort", abort);
  abort();
  try {
    const params = new URLSearchParams(requests.filter(request => !request.signal.aborted).map(request => ["asset", request.id]));
    params.set("history", "0");
    const data: MarketDataResult = await privateJson(`/api/assets/market-data?${params}`, controller.signal, webMarketHeaders);
    for (const request of requests) {
      if (request.signal.aborted) request.reject(request.signal.reason);
      else request.resolve({ ...data, assets: data.assets.filter(asset => asset.assetId === request.id) });
    }
  } catch (error) {
    for (const request of requests) request.reject(error);
  } finally {
    for (const request of requests) request.signal.removeEventListener("abort", abort);
  }
}

function queueMarketAsset(client: QueryClient, id: string, signal: AbortSignal) {
  return new Promise<MarketDataResult>((resolve, reject) => {
    let queue = assetRequests.get(client);
    if (!queue) {
      queue = [];
      assetRequests.set(client, queue);
      setTimeout(() => {
        const requests = assetRequests.get(client) ?? [];
        assetRequests.delete(client);
        for (let i = 0; i < requests.length; i += 25) void loadMarketAssets(requests.slice(i, i + 25));
      }, 10);
    }
    queue.push({ id, signal, resolve, reject });
  });
}

// Reuse one options object per client and asset: observers compare options
// shallowly, so freshly created keys, callbacks or staleTime functions would
// emit observerOptionsUpdated on every render (including the shared
// one-second display tick). The cache is cleared with the private session.
function marketAssetQueryOptions(client: QueryClient, id: string, queryKey: readonly string[]) {
  const catalogState = client.getQueryState(marketDataOptions.queryKey);
  const catalog = catalogState?.data;
  const cached = catalog?.assets.find(asset => asset.assetId === id);
  return queryOptions({
    queryKey,
    initialData: cached && catalog ? { ...catalog, assets: [cached] } : undefined,
    initialDataUpdatedAt: catalogState?.dataUpdatedAt,
    staleTime: query => {
      if (query.state.data?.provider === "jupiter") return marketPriceMs;
      const at = query.state.data?.assets[0]?.priceRetrievedAt;
      return at == null || !query.state.data ? 0 : Math.max(0, marketPriceMs - (query.state.data.retrievedAt - at));
    },
    gcTime: Infinity, retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false,
    queryFn: async ({ signal }): Promise<MarketDataResult> => {
      const data = await queueMarketAsset(client, id, signal);
      signal.throwIfAborted();
      const next = data.assets[0];
      if (!next) throw new Error("Market asset unavailable");
      const current = client.getQueryData<MarketDataResult>(queryKey)?.assets[0];
      const latestCatalog = client.getQueryState(marketDataOptions.queryKey);
      const latest = latestCatalog?.data?.assets.find(asset => asset.assetId === id);
      const merged = mergeMarketAsset(latest, mergeMarketAsset(current, next, data.retrievedAt), data.retrievedAt);
      if (latestCatalog?.data && latest && latestCatalog.data.provider === data.provider) {
        client.setQueryData(marketDataOptions.queryKey, {
          ...latestCatalog.data,
          assets: latestCatalog.data.assets.map(asset => asset.assetId === id ? merged : asset),
        }, { updatedAt: latestCatalog.dataUpdatedAt });
      }
      return { ...data, assets: [merged] };
    },
  });
}
export function marketAssetOptions(client: QueryClient, id: string) {
  let cache = marketAssetOptionCache.get(client);
  if (!cache) { cache = new Map(); marketAssetOptionCache.set(client, cache); }
  let options = cache.get(id);
  if (!options) {
    const queryKey = ["private", "market-asset", id];
    options = marketAssetQueryOptions(client, id, queryKey);
    cache.set(id, options);
  }
  return options;
}
