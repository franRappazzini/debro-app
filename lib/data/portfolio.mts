import { queryOptions } from "@tanstack/react-query";
import { privateJson } from "./queries.mts";
import type { Portfolio } from "../portfolio/holdings.mts";
export const portfolioOptions = queryOptions({
  queryKey: ["private", "portfolio"],
  queryFn: async ({ signal }): Promise<Portfolio> => privateJson("/api/portfolio", signal),
  staleTime: 60_000, gcTime: 30 * 60_000, retry: false,
  refetchInterval: 60_000,
});
