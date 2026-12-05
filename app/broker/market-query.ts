"use client";
import { useEffect, useSyncExternalStore } from "react";
import { useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { marketAssetOptions, marketDataOptions } from "@/lib/data/queries.mts";
import { marketAtElapsed } from "./market-freshness.mts";
let clock=0;
const listeners=new Set<()=>void>();
const subscribe=(listener:()=>void)=>{listeners.add(listener);return()=>listeners.delete(listener)};
const tick=()=>{clock=Date.now();for(const listener of listeners)listener()};
function useMarketView(query: Pick<UseQueryResult<import("@/lib/market-data/contract.mts").MarketDataResult>,
 "data" | "dataUpdatedAt" | "isPending" | "isError" | "isFetching" | "refetch">) {
 const now=useSyncExternalStore(subscribe,()=>clock,()=>0);
 const elapsed=now&&query.dataUpdatedAt?Math.max(0,now-query.dataUpdatedAt):0;
 const data = query.data ? marketAtElapsed(query.data, elapsed) : undefined;
 const viewState = !data ? query.isPending ? "loading" : "error"
  : data.assets.length && data.assets.every(asset => asset.availability === "unavailable") ? "error"
  : query.isError || data.assets.some(asset => asset.freshness === "stale") ? "stale" : "fresh";
 return {...query, data, viewState} as const;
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
 const newer = fromCatalog?.priceRetrievedAt != null &&
  (asset?.priceRetrievedAt == null || fromCatalog.priceRetrievedAt > asset.priceRetrievedAt);
 return useMarketView(newer && catalog.data && fromCatalog ? {
  ...query, data: { ...catalog.data, assets: [fromCatalog] }, dataUpdatedAt: catalog.dataUpdatedAt,
 } : query);
}

/** One shared display clock, with no network refresh callback. */
export function MarketDataClock() {
 useEffect(()=>{tick();const timer=window.setInterval(tick,1000);return()=>window.clearInterval(timer)},[]);
 return null;
}
