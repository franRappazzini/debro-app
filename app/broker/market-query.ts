"use client";
import { useEffect, useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";
import { marketDataOptions } from "@/lib/data/queries.mts";
import { marketAtElapsed } from "./market-freshness.mts";
let clock=0;
const listeners=new Set<()=>void>();
const subscribe=(listener:()=>void)=>{listeners.add(listener);return()=>listeners.delete(listener)};
const tick=()=>{clock=Date.now();for(const listener of listeners)listener()};
export function useMarketData() {
 const query=useQuery(marketDataOptions);
 const now=useSyncExternalStore(subscribe,()=>clock,()=>0);
 const elapsed=now&&query.dataUpdatedAt?Math.max(0,now-query.dataUpdatedAt):0;
 return {...query,data:query.data?marketAtElapsed(query.data,elapsed):undefined};
}
/** One shared clock and one refresh observer inside the authenticated session. */
export function MarketDataRefresh() {
 useQuery({ ...marketDataOptions, refetchInterval: 60_000, refetchIntervalInBackground: false });
 useEffect(()=>{tick();const timer=window.setInterval(tick,1000);return()=>window.clearInterval(timer)},[]);
 return null;
}
