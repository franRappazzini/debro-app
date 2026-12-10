import { queryOptions } from "@tanstack/react-query";
import type { WalletPnlToken } from "../portfolio/coingecko-pnl.mts";
import { portfolioRefreshMs } from "../portfolio/funds-view.mts";
import { privateJson } from "./queries.mts";

export type WalletPnlResponse = { retrievedAt: number; complete: boolean; tokens: WalletPnlToken[] };

/** One session-owned P&L query per wallet; the scope partitions identity. */
export const walletPnlBaseKey = (wallet: string) => ["private", "wallet-pnl", wallet] as const;

export function walletPnlOptions(wallet: string, scope: string) {
  return queryOptions({
    queryKey: [...walletPnlBaseKey(wallet), scope],
    queryFn: ({ signal }): Promise<WalletPnlResponse> => {
      const params = new URLSearchParams({ wallet });
      return privateJson(`/api/portfolio/pnl?${params}`, signal, { "X-DeBro-Session-Scope": scope });
    },
    staleTime: portfolioRefreshMs,
    gcTime: Infinity,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
}
