"use client";
import { useQuery } from "@tanstack/react-query";
import { marketDataOptions } from "@/lib/data/queries.mts";
export function useMarketData() { return useQuery(marketDataOptions); }

/** Mount once in the broker shell so all consumers share one refresh timer. */
export function MarketDataRefresh() {
  useQuery({ ...marketDataOptions, refetchInterval: 60_000, refetchIntervalInBackground: false });
  return null;
}
