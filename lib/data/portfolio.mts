import { queryOptions, type QueryClient } from "@tanstack/react-query";
import { privateJson, RequestRateLimited, SessionRejected } from "./queries.mts";
import { retainPortfolioEvidence } from "../portfolio/view.mts";
import type { Portfolio } from "../portfolio/holdings.mts";
import { applyPortfolioSettlement, type PortfolioSettlement, type SettlementPosition } from "../portfolio/settlement.mts";

import { portfolioRefreshMs } from "../portfolio/funds-view.mts";

export { portfolioRefreshMs };
export const associationValidityMs = 120_000;
export const associationOptions = queryOptions({
  queryKey: ["private", "wallet-association"],
  queryFn: ({ signal }): Promise<{ associatedWallets: string[]; associationVerifiedAt: number }> =>
    privateJson("/api/portfolio?view=association", signal),
  staleTime: 110_000, gcTime: Infinity, retry: false,
  refetchOnWindowFocus: false, refetchOnReconnect: false,
});

const settlementIndexFloor = new WeakMap<QueryClient, Map<string, number>>();
function applyIndexFloor(snapshot: Portfolio, floor: number): Portfolio {
  if (snapshot.cluster !== "mainnet" || snapshot.indexedAt === undefined || !floor || (snapshot.indexedAt ?? 0) >= floor) return snapshot;
  return { ...snapshot,
    fundsStatus: snapshot.fundsStatus === "fresh" ? "stale" : snapshot.fundsStatus,
    positionsStatus: snapshot.positionsStatus === "fresh" ? "stale" : snapshot.positionsStatus,
  };
}

const limitedUntil = new WeakMap<QueryClient, number>();
export const selectedPortfolioOptions = (wallet?: string) => queryOptions({
  queryKey: wallet ? ["private", "portfolio", wallet] : ["private", "portfolio"],
  queryFn: async ({ signal, client, queryKey }): Promise<Portfolio> => {
    const until = limitedUntil.get(client) ?? 0;
    if (Date.now() < until) throw new RequestRateLimited(until);
    try {
      const next: Portfolio = await privateJson(wallet ? `/api/portfolio?wallet=${encodeURIComponent(wallet)}` : "/api/portfolio", signal);
      signal.throwIfAborted();
      return applyIndexFloor(retainPortfolioEvidence(client.getQueryData<Portfolio>(queryKey), next), settlementIndexFloor.get(client)?.get(wallet ?? "") ?? 0);
    } catch (error) {
      if (error instanceof RequestRateLimited) limitedUntil.set(client, error.until);
      throw error;
    }
  },
  staleTime: portfolioRefreshMs, gcTime: Infinity, retry: false,
  refetchOnMount: false, refetchOnWindowFocus: false, refetchOnReconnect: false,
});

export const portfolioOptions = selectedPortfolioOptions();

export function refreshPortfolio(client: QueryClient, wallet?: string) {
  return client.fetchQuery({ ...selectedPortfolioOptions(wallet), staleTime: 0 });
}

/** Update only an existing session-owned wallet query; a disposed cache stays empty. */
export function applySettlementToCache(client: QueryClient, wallet: string, effect: PortfolioSettlement,
  now: number, position?: SettlementPosition) {
  if (effect.wallet !== wallet) return false;
  const queryKey = selectedPortfolioOptions(wallet).queryKey;
  const state = client.getQueryState<Portfolio>(queryKey);
  if (!state?.data) return false;
  const next = applyPortfolioSettlement(state.data, effect, now, position);
  if (!next) return false;
  if (next !== state.data) client.setQueryData(queryKey, next, { updatedAt: state.dataUpdatedAt });
  return true;
}

export function portfolioRoute(path: string) {
  return path === "/" || path === "/portfolio";
}

export function portfolioRefreshDue(updatedAt: number, now: number) {
  return !updatedAt || now - updatedAt >= portfolioRefreshMs;
}

export async function catchUpPortfolio(load: () => Promise<Portfolio>, settledAt: number, signal: AbortSignal,
  wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))) {
  for (const delay of [0, 4_000, 12_000, 30_000]) {
    if (delay) await wait(delay);
    if (signal.aborted || (delay > 0 && typeof document !== "undefined" && document.hidden)) break;
    try {
      const snapshot = await load();
      if (snapshot.cluster !== "mainnet" || snapshot.fundsStatus === "disabled" ||
          snapshot.fundsStatus === "fresh" && snapshot.positionsStatus === "fresh" &&
          snapshot.indexedAt != null && snapshot.indexedAt >= settledAt) break;
    } catch (error) {
      if (error instanceof SessionRejected || error instanceof RequestRateLimited) break;
    }
  }
  return true;
}

/** A settlement event survives route changes, but is canceled with its authenticated cache. */
export function refreshAfterSettlement(client: QueryClient, operationId: string, settledAt: number, wallet?: string) {
  const floors = settlementIndexFloor.get(client) ?? new Map<string, number>();
  const floor = Math.max(floors.get(wallet ?? "") ?? 0, settledAt);
  floors.set(wallet ?? "", floor);
  settlementIndexFloor.set(client, floors);
  const { queryKey } = selectedPortfolioOptions(wallet);
  const current = client.getQueryState(queryKey);
  if (current?.data && (current.data.indexedAt ?? 0) < floor) {
    client.setQueryData(queryKey, applyIndexFloor(current.data, floor), { updatedAt: current.dataUpdatedAt });
  }
  return client.fetchQuery({
    queryKey: ["private", "portfolio-settlement", operationId],
    queryFn: ({ signal }) => catchUpPortfolio(() => refreshPortfolio(client, wallet), settledAt, signal),
    staleTime: Infinity, gcTime: Infinity,
  }).catch(() => undefined);
}
