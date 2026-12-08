import { queryOptions } from "@tanstack/react-query";
import type { InvestmentHistoryPage } from "../transactions/investment-history.mts";
import { privateJson } from "./queries.mts";

export const investmentHistoryKey = (wallet: string) => ["private", "investment-history", wallet] as const;

export function investmentHistoryOptions(wallet: string, scope: string, assetId: string | undefined, before: string | null) {
  return queryOptions({
    queryKey: [...investmentHistoryKey(wallet), scope, assetId ?? null, before],
    queryFn: ({ signal }): Promise<InvestmentHistoryPage> => {
      const params = new URLSearchParams({ wallet });
      if (assetId) params.set("asset", assetId);
      if (before) params.set("before", before);
      return privateJson(`/api/trading/investment-history?${params}`, signal, { "X-DeBro-Session-Scope": scope });
    },
    retry: false,
  });
}
