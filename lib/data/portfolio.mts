import { queryOptions, type QueryClient } from "@tanstack/react-query";
import { privateJson, RequestRateLimited } from "./queries.mts";
import { retainPortfolioEvidence } from "../portfolio/view.mts";
import type { Portfolio } from "../portfolio/holdings.mts";
import { applyPortfolioSettlement, mergeScopedSettlement, type PortfolioSettlement, type SettlementPosition } from "../portfolio/settlement.mts";
import { walletPnlBaseKey } from "./wallet-pnl.mts";
import { verifiedAssets } from "../market-data/verified-assets.mts";

import { portfolioRefreshMs } from "../portfolio/funds-view.mts";

export { portfolioRefreshMs };
export const associationValidityMs = 120_000;
export type WalletAssociation = {
  associatedWallets: string[];
  associationVerifiedAt: number;
} & ({
  network: "mainnet";
  sessionScope: string;
  expiresAt: number;
  mainnetFunding: boolean;
  mainnetWithdraw: boolean;
  requestedAt: number;
} | { network?: undefined });
export const associationOptions = queryOptions({
  queryKey: ["private", "wallet-association"],
  queryFn: async ({ signal }): Promise<WalletAssociation> => {
    const requestedAt = Date.now();
    const association = await privateJson("/api/portfolio?view=association", signal);
    return { ...association, requestedAt };
  },
  staleTime: 110_000, gcTime: Infinity, retry: false,
  refetchOnWindowFocus: false, refetchOnReconnect: false,
});

const limitedUntil = new WeakMap<QueryClient, number>();
/** Refresh before the five-minute display staleness boundary, not after it. */
export const portfolioRefreshIntervalMs = portfolioRefreshMs - 30_000;
/** Foreground refresh is enabled for the Mainnet wallet session only; Devnet keeps its existing cadence. */
export function portfolioRefreshOptions(mainnet: boolean) {
  return mainnet ? { refetchInterval: portfolioRefreshIntervalMs, refetchIntervalInBackground: false,
    refetchOnWindowFocus: true, refetchOnReconnect: true } as const : {};
}
export const selectedPortfolioOptions = (wallet?: string) => queryOptions({
  queryKey: wallet ? ["private", "portfolio", wallet] : ["private", "portfolio"],
  queryFn: async ({ signal, client, queryKey }): Promise<Portfolio> => {
    const until = limitedUntil.get(client) ?? 0;
    if (Date.now() < until) throw new RequestRateLimited(until);
    try {
      const next: Portfolio = await privateJson(wallet ? `/api/portfolio?wallet=${encodeURIComponent(wallet)}` : "/api/portfolio", signal);
      signal.throwIfAborted();
      return retainPortfolioEvidence(client.getQueryData<Portfolio>(queryKey), next);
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
  // Realized/unrealized evidence for this wallet is no longer current.
  void client.invalidateQueries({ queryKey: walletPnlBaseKey(wallet) });
  const queryKey = selectedPortfolioOptions(wallet).queryKey;
  const state = client.getQueryState<Portfolio>(queryKey);
  if (!state?.data) return false;
  const next = applyPortfolioSettlement(state.data, effect, now, position);
  if (!next) return false;
  if (next !== state.data) client.setQueryData(queryKey, next, { updatedAt: state.dataUpdatedAt });
  return true;
}

/** A single finalized RPC fallback survives navigation but not disposal of its private cache. */
export function refreshAfterSettlement(client: QueryClient, operationId: string, slot: string | undefined, wallet: string, assetId?: string) {
  void client.invalidateQueries({ queryKey: walletPnlBaseKey(wallet) });
  const validSlot = slot !== undefined && /^(0|[1-9]\d{0,19})$/u.test(slot) && BigInt(slot) <= BigInt("18446744073709551615") ? slot : undefined;
  const settlementKey = ["private", "portfolio-settlement", wallet, operationId];
  if (client.getQueryData(settlementKey) === true) return Promise.resolve(true);
  const { queryKey } = selectedPortfolioOptions(wallet);
  const current = client.getQueryState(queryKey);
  const query = client.getQueryCache().find({ queryKey, exact: true });
  const asset = verifiedAssets.find(item => item.assetId === assetId);
  const focus = validSlot !== undefined && asset && current?.data?.tokenAccounts && current.data.observationSlots &&
    (current.data.fundsStatus === "fresh" && current.data.positionsStatus === "fresh" || Boolean(current.data.pendingSettlements?.length)) ? asset : undefined;
  if (current?.data) {
    const previousFloor = current.data.settlementFloor;
    const floor = validSlot === undefined ? previousFloor : previousFloor === undefined || BigInt(validSlot) > BigInt(previousFloor) ? validSlot : previousFloor;
    client.setQueryData(queryKey, { ...current.data, settlementFloor: floor,
      ...(focus ? { pendingSettlements: [...new Set([...(current.data.pendingSettlements ?? []), operationId])] } : {}),
      fundsStatus: "stale", positionsStatus: "stale" }, { updatedAt: current.dataUpdatedAt });
  }
  return client.fetchQuery({
    queryKey: settlementKey,
    queryFn: async ({ signal }) => {
      const params = `?wallet=${encodeURIComponent(wallet)}${validSlot === undefined ? "" : `&minSlot=${validSlot}`}${focus ? `&asset=${encodeURIComponent(focus.assetId)}` : ""}`;
      const next: Portfolio = await privateJson(`/api/portfolio${params}`, signal);
      signal.throwIfAborted();
      if (query && client.getQueryCache().find({ queryKey, exact: true }) === query) {
        const existing = client.getQueryData<Portfolio>(queryKey);
        if (focus) {
          const merged = existing && mergeScopedSettlement(existing, next, wallet, operationId, focus.mint);
          if (!merged) throw new Error("portfolio-settlement-scope-unavailable");
          const updatedAt = client.getQueryState(queryKey)?.dataUpdatedAt;
          client.setQueryData(queryKey, merged, { updatedAt });
          return true;
        }
        const retained = retainPortfolioEvidence(existing, next);
        // Legacy receipts without a slot cannot prove that the response is
        // after the settlement; keep the display explicitly stale.
        const result = validSlot === undefined ? { ...retained, fundsStatus: "stale" as const, positionsStatus: "stale" as const } : retained;
        client.setQueryData(queryKey, result);
        if (validSlot !== undefined && (result.fundsStatus !== "fresh" || result.positionsStatus !== "fresh" ||
            !result.observationSlots || BigInt(result.observationSlots.sol) < BigInt(validSlot) ||
            Object.values(result.observationSlots.tokenPrograms).some(observed => BigInt(observed) < BigInt(validSlot)))) {
          throw new Error("portfolio-settlement-slot-unavailable");
        }
      }
      return true;
    },
    staleTime: Infinity, gcTime: Infinity,
  }).catch(() => undefined);
}
