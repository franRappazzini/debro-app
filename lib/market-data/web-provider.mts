import type { MarketDataResult } from "./contract.mts";

type MarketReader = (
  ids?: readonly string[], options?: { includeHistory: boolean; signal?: AbortSignal },
) => Promise<MarketDataResult>;

type Selection = { provider: "coingecko" } | { provider: "jupiter"; read: MarketReader };

/** A server composition choice. No environment, request, or credential can change it. */
export function selectWebMarketReader(coingecko: MarketReader, selection: Selection = { provider: "coingecko" }): MarketReader {
  switch (selection.provider) {
    case "coingecko": return coingecko;
    case "jupiter": return selection.read;
    default: throw new Error("Invalid web market provider");
  }
}
