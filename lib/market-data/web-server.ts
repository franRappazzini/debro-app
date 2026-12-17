import "server-only";
import { getDevelopmentJupiterAccess } from "../transactions/development-jupiter";
import { createJupiterMarketServer } from "./jupiter/server";
import { createJupiterWebMarket } from "./jupiter/web-market.mts";
import { getMarketData } from "./server";
import { selectWebMarketReader } from "./web-provider.mts";

const coingecko = selectWebMarketReader(getMarketData);
let jupiter: ReturnType<typeof selectWebMarketReader> | undefined;

export const getWebMarketData: typeof coingecko = async (ids, options) => {
  const access = await getDevelopmentJupiterAccess("market");
  if (!access) return coingecko(ids, options);
  jupiter ??= selectWebMarketReader(getMarketData, {
    provider: "jupiter", read: createJupiterWebMarket(createJupiterMarketServer(access)),
  });
  return jupiter(ids, options);
};
