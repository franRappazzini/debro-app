import "server-only";
import { connection } from "next/server";
import { createCoinGeckoAdapter } from "./coingecko/adapter.mts";

let adapter: ReturnType<typeof createCoinGeckoAdapter> | undefined;
export async function getMarketData(assetIds?: readonly string[]) {
  await connection();
  adapter ??= createCoinGeckoAdapter();
  return adapter.getMarketData(assetIds);
}
