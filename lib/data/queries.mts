import { queryOptions, QueryClient } from "@tanstack/react-query";
import type { Catalog } from "../xstocks/catalog.mts";

export class SessionRejected extends Error {}
export async function privateJson(url: string, signal: AbortSignal) {
  const response = await fetch(url, { credentials: "same-origin", cache: "no-store", signal });
  if (response.status === 401 || response.status === 403) throw new SessionRejected("Session rejected");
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
// Cancel first: an old in-flight response must never repopulate a closed session.
export function clearPrivateQueries(client: QueryClient) {
  void client.cancelQueries();
  client.clear();
}

/** One session-scoped research query, shared by every market surface. */
export const marketDataOptions = queryOptions({
  queryKey: ["private", "market-data"],
  queryFn: async ({ signal }): Promise<import("../market-data/contract.mts").MarketDataResult> => privateJson("/api/assets/market-data", signal),
  staleTime: 60_000,
  gcTime: 30 * 60_000,
  retry: false,
});
