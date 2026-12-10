"use client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { walletPnlOptions } from "@/lib/data/wallet-pnl.mts";
import type { Position } from "@/lib/portfolio/holdings.mts";
import { walletPerformancePresentation } from "@/lib/portfolio/performance.mts";
import { useWalletSession } from "./wallet-session";

/**
 * One wallet-scoped P&L observation shared by the Portfolio summary and rows.
 * It never polls per asset and keeps the last successful response on error.
 */
export function useWalletPerformance(positions: readonly Position[], positionsKnown = true, now?: number, positionsStale = false) {
  const session = useWalletSession();
  const wallet = process.env.NEXT_PUBLIC_DEBRO_CANARY === "true" ? session?.selected?.address : undefined;
  const scope = session?.sessionScope ?? "";
  const query = useQuery({ ...walletPnlOptions(wallet ?? "", scope), enabled: Boolean(wallet && scope) });
  const client = useQueryClient();
  const { view, stale } = walletPerformancePresentation({ data: query.data, failed: query.isError, positions, positionsKnown, positionsStale, now, receivedAt: query.dataUpdatedAt });
  const refresh = () => {
    if (!wallet || !scope) return;
    void client.fetchQuery({ ...walletPnlOptions(wallet, scope), staleTime: 0 }).catch(() => undefined);
  };
  return { query, view, stale, refresh } as const;
}
