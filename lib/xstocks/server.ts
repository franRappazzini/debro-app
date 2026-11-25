import "server-only";
import { catalogEnvironment, createCatalogClient } from "./catalog.mts";
import { createDevnetMintVerifier } from "./devnet.mts";
import { createIndicativeUsdQuoteLoader } from "./prices.mts";

// Mainnet data is deliberately unavailable in this development milestone.
// Unknown configuration fails closed rather than silently selecting another network.
let client: ReturnType<typeof createCatalogClient> | undefined;
export async function getCatalog() {
  const environment = catalogEnvironment(process.env.XSTOCKS_ENVIRONMENT);
  client ??= createCatalogClient({ environment, verifyMints: createDevnetMintVerifier(),
    loadPrices: createIndicativeUsdQuoteLoader(environment) });
  return client();
}
