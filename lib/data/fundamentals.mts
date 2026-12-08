import { queryOptions } from "@tanstack/react-query";
import type { CompactFundamentals } from "../edgar/snapshots/view.mts";
import { privateJson } from "./queries.mts";

export type FundamentalsStatus = "available" | "stale" | "pending" | "unsupported" | "unavailable" | "ambiguous";
export type FundamentalsResponse = {
  assetId: string;
  status: FundamentalsStatus;
  reason: string | null;
  source: "SEC EDGAR";
  issuer?: {
    registrant?: { cik: string; name: string; entityType: string | null; fiscalYearEnd: string | null };
    reason?: string;
    profile?: string;
  };
  security?: { ticker: string; isin: string | null; exchange: string | null };
  fundamentals?:
    | null
    | {
        status: "available" | "stale" | "pending" | "unavailable";
        checkedAt: string | null;
        attemptedAt: string | null;
        reason: string | null;
        builtAt: string | null;
        data: CompactFundamentals | null;
      };
  filings?: null | {
    status: "available" | "stale" | "pending" | "unavailable";
    checkedAt: string | null;
    attemptedAt: string | null;
    reason: string | null;
    builtAt: string | null;
    data: readonly { form: string; filingDate: string; reportDate: string | null; accession: string; documentUrl: string }[];
  };
};

export const fundamentalsKey = (assetId: string) => ["private", "fundamentals", assetId] as const;

export function fundamentalsOptions(assetId: string) {
  return queryOptions({
    queryKey: fundamentalsKey(assetId),
    queryFn: async ({ signal }): Promise<FundamentalsResponse> =>
      privateJson(`/api/assets/${encodeURIComponent(assetId)}/fundamentals`, signal),
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    staleTime: 60_000,
    gcTime: 30 * 60_000,
  });
}
