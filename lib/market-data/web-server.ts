import "server-only";
import { getMarketData } from "./server";
import { selectWebMarketReader } from "./web-provider.mts";

// The reviewed deployment composition remains CoinGecko. Only the offline
// fixture supplies Jupiter until a separately approved release changes this.
export const getWebMarketData = selectWebMarketReader(getMarketData);
