import "server-only";

export type ReferenceCostProvider = "coingecko" | "jupiter-price-v3";

// Reference-cost display has its own cutover decision, independent of market prices.
export const referenceCostProvider: ReferenceCostProvider = "coingecko";
