export const demoMarketPath = "/assets/debro-demo";

export function matchesDemoMarket(query: string) {
  const value = query.trim().toLowerCase();
  return Boolean(value && "debro demo dstock dusdc solana devnet".includes(value));
}
