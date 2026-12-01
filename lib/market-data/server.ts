import "server-only";
import { connection } from "next/server";
import { createCoinGeckoAdapter } from "./coingecko/adapter.mts";
let adapter:ReturnType<typeof createCoinGeckoAdapter>|undefined;
export async function getMarketData(){await connection();adapter??=createCoinGeckoAdapter();return adapter.getMarketData()}
