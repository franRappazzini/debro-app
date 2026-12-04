import { queryOptions } from "@tanstack/react-query";
import { privateJson } from "./queries.mts";
import { retainPortfolioEvidence } from "../portfolio/view.mts";
import type { Portfolio } from "../portfolio/holdings.mts";
export const portfolioRefreshMs = 60_000;
export const portfolioOptions = queryOptions({
  queryKey: ["private", "portfolio"],
  queryFn: async ({ signal, client, queryKey }): Promise<Portfolio> => {
    const next: Portfolio = await privateJson("/api/portfolio", signal);
    signal.throwIfAborted();
    return retainPortfolioEvidence(client.getQueryData<Portfolio>(queryKey), next);
  },
  refetchInterval: portfolioRefreshMs, refetchIntervalInBackground: false, staleTime: portfolioRefreshMs, gcTime: 30 * 60_000, retry: false,
});
