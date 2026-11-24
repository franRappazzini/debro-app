import "server-only";
import { createCatalogClient } from "./catalog.mts";
import { createDevnetMintVerifier } from "./devnet.mts";

// Mainnet data is deliberately unavailable in this development milestone.
// Unknown configuration fails closed rather than silently selecting another network.
let client: ReturnType<typeof createCatalogClient> | undefined;
export async function getCatalog() {
  const environment = process.env.XSTOCKS_ENVIRONMENT ?? "development";
  if (environment !== "development" && environment !== "stage") throw new Error("Unsupported xStocks environment");
  client ??= createCatalogClient({ environment, verifyMints: createDevnetMintVerifier() });
  return client();
}
