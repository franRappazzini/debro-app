import "server-only";
import { getMarketData } from "./server";

// This binding is replaced only inside the isolated offline browser build.
// A deployed build reads CoinGecko. There is no request or environment switch.
export const getWebMarketData: (
  ids?: readonly string[], options?: { includeHistory: boolean; signal?: AbortSignal },
) => ReturnType<typeof getMarketData> = getMarketData;
