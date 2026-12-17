import "server-only";
import { getDevelopmentJupiterAccess } from "../transactions/development-jupiter";

export type ReferenceCostProvider = "coingecko" | "jupiter-price-v3";

// The distinct reference decision changes the response tag and presentation together.
export async function getReferenceCostProvider(): Promise<ReferenceCostProvider> {
  return (await getDevelopmentJupiterAccess("market"))?.allowsReferenceCosts()
    ? "jupiter-price-v3" : "coingecko";
}
