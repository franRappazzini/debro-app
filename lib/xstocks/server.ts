import "server-only";
import { connection } from "next/server";
import { catalogEnvironment, createCatalogClient } from "./catalog.mts";
import { createPriceClient } from "./prices.mts";
import type { Asset } from "./catalog.mts";
import { createDevnetMintVerifier } from "./devnet.mts";

// Mainnet data is deliberately unavailable in this development milestone.
// Unknown configuration fails closed rather than silently selecting another network.
let client: ReturnType<typeof createCatalogClient> | undefined;
export async function getCatalog() {
  // Even cache-hit freshness checks must run after the request-time boundary.
  await connection();
  const environment = catalogEnvironment(process.env.XSTOCKS_ENVIRONMENT);
  client ??= createCatalogClient({ environment, verifyMints: createDevnetMintVerifier() });
  return client();
}

let prices: ReturnType<typeof createPriceClient> | undefined;
export async function getReferencePrices(assets: readonly Asset[]) {
  await connection();
  prices ??= createPriceClient({ environment: catalogEnvironment(process.env.XSTOCKS_ENVIRONMENT) });
  return prices(assets);
}
