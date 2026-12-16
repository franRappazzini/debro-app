"use client";
import { useCallback, useEffect, useSyncExternalStore } from "react";
import { useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { marketAssetOptions, marketDataOptions, refreshMarketData, RequestRateLimited, wakesMarketRefresh } from "@/lib/data/queries.mts";
import { hasNewerMarketPrice, marketPriceMs, type MarketDataResult } from "@/lib/market-data/contract.mts";
import { createRefreshLoop } from "@/lib/data/refresh-loop.mts";
import { marketAtElapsed } from "./market-freshness.mts";
let clock=0;
const listeners=new Set<()=>void>();
const subscribe=(listener:()=>void)=>{listeners.add(listener);return()=>listeners.delete(listener)};
const tick=()=>{clock=Date.now();for(const listener of listeners)listener()};
function useMarketView(query: Pick<UseQueryResult<MarketDataResult>,
  "data" | "dataUpdatedAt" | "isPending" | "isError" | "isFetching" | "refetch">) {
  const now=useSyncExternalStore(subscribe,()=>clock,()=>0);
  const elapsed=now&&query.dataUpdatedAt?Math.max(0,now-query.dataUpdatedAt):0;
  const data = query.data ? marketAtElapsed(query.data, elapsed) : undefined;
  const viewState = !data ? query.isPending ? "loading" : "error"
   : data.assets.length && data.assets.every(asset => asset.availability === "unavailable") ? "error"
   : query.isError || data.assets.some(asset => asset.freshness === "stale") ? "stale" : "fresh";
  // `raw` is the unaged observation: valuation display may keep a compatible
  // last-known price longer than the market panels' normal retention.
  return {...query, data, raw: query.data, elapsed, viewState} as const;
}
export function useMarketData(enabled = true) {
  return useMarketView(useQuery({ ...marketDataOptions, enabled }));
}

export function useMarketAsset(id: string) {
  const client = useQueryClient();
  const catalog = useQuery({ ...marketDataOptions, enabled: false });
  const options = marketAssetOptions(client, id);
  const query = useQuery(options);
  const fromCatalog = catalog.data?.assets.find(asset => asset.assetId === id);
  const asset = query.data?.assets[0];
  const newer = catalog.data?.provider === "jupiter" || query.data?.provider === "jupiter"
    ? catalog.dataUpdatedAt > query.dataUpdatedAt : hasNewerMarketPrice(fromCatalog, asset);
  return useMarketView(newer && catalog.data && fromCatalog ? {
   ...query, data: { ...catalog.data, assets: [fromCatalog] }, dataUpdatedAt: catalog.dataUpdatedAt,
  } : query);
}

/**
 * The single display and refresh clock for authenticated broker sessions.
 * The refresh loop is foreground-only, refreshes the shared catalog only
 * while an enabled consumer exists, and backs off on failure or Retry-After.
 */
function isMarketQuery(query: { queryKey: readonly unknown[] }) {
  return query.queryKey[0] === "private" &&
    (query.queryKey[1] === "market-data" || query.queryKey[1] === "market-asset");
}

export function MarketDataClock() {
  const client = useQueryClient();
  const cache = client.getQueryCache();
  const subscribeToMarket = useCallback((notify: () => void) => cache.subscribe(event => {
    if (isMarketQuery(event.query)) notify();
  }), [cache]);
  const useCandidateCadence = useSyncExternalStore(subscribeToMarket, useCallback(() =>
    cache.findAll({ predicate: isMarketQuery }).some(query => (query.state.data as MarketDataResult | undefined)?.provider === "jupiter"),
  [cache]), () => false);
  const refreshEnabled = process.env.NEXT_PUBLIC_DEBRO_CANARY === "true" || useCandidateCadence;
  useEffect(()=>{tick();const timer=window.setInterval(tick,1000);return()=>window.clearInterval(timer)},[]);
  useEffect(() => {
    // The Mainnet session and offline candidate use this single cadence.
    // Deployed Devnet keeps its on-demand refresh behavior.
    if (!refreshEnabled) return;
    const loop = createRefreshLoop({
      now: Date.now,
      visible: () => document.visibilityState === "visible",
      // Any enabled market consumer (shared catalog or one targeted asset
      // observation) keeps the shared catalog warm; there is never one timer
      // per component or per asset.
      active: () => cache.findAll({ predicate: query => query.isActive() && isMarketQuery(query) }).length > 0,
      dataUpdatedAt: () => {
        const full = client.getQueryState(marketDataOptions.queryKey)?.dataUpdatedAt ?? 0;
        if (!useCandidateCadence || full) return full;
        return Math.max(0, ...cache.findAll({ predicate: isMarketQuery })
          .filter(query => query.isActive()).map(query => query.state.dataUpdatedAt));
      },
      refresh: () => refreshMarketData(client),
      retryAfterMs: error => error instanceof RequestRateLimited ? Math.max(0, error.until - Date.now()) : undefined,
      policy: { intervalMs: marketPriceMs, minBackoffMs: marketPriceMs, maxBackoffMs: 5 * 60_000 },
      refreshTimeoutMs: 30_000,
      // A hung transport would otherwise be joined by every later attempt.
      // Cancelling the shared key may also release a request another consumer
      // started; a fresh request replaces it immediately.
      onTimeout: () => { void client.cancelQueries({ queryKey: marketDataOptions.queryKey, exact: true }); },
      setTimer: (callback, delay) => window.setTimeout(callback, delay),
      clearTimer: handle => window.clearTimeout(handle as number),
    });
    const wake = () => loop.wake();
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("focus", wake);
    window.addEventListener("online", wake);
    const unsubscribe = client.getQueryCache().subscribe(event => { if (wakesMarketRefresh(event)) wake(); });
    loop.start();
    return () => {
      loop.stop();
      unsubscribe();
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("focus", wake);
      window.removeEventListener("online", wake);
    };
  }, [cache, client, refreshEnabled, useCandidateCadence]);
  return null;
}
