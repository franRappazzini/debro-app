import { endpoints, object, type Asset } from "./catalog.mts";

// The Owner confirmed that public price-data.quote is denominated in USD.
// The API does not return an exchange/source timestamp; these are indicative
// display values, never executable trading prices or evidence of freshness.
export function createIndicativeUsdQuoteLoader(environment: keyof typeof endpoints, fetcher: typeof fetch = fetch) {
  if (environment !== "stage" && environment !== "development") throw new Error("Unsupported xStocks environment");
  return async function loadPrices(assets: readonly Asset[]): Promise<readonly (number | null)[]> {
    const quotes: (number | null)[] = Array(assets.length).fill(null);
    // Optional price requests must not delay catalog availability indefinitely.
    const signal = AbortSignal.timeout(8_000);
    let next = 0;
    async function worker() {
      while (next < assets.length && !signal.aborted) {
        const index = next++;
        const asset = assets[index];
        if (asset.verification !== "verified") continue;
        try {
          const response = await fetcher(`${endpoints[environment]}/public/assets/${encodeURIComponent(asset.ticker)}/price-data`, {
            headers: { Accept: "application/json" }, cache: "no-store", redirect: "error", signal,
          });
          if (!response.ok) continue;
          const value = object(await response.json()).quote;
          if (typeof value === "number" && Number.isFinite(value) && value > 0) quotes[index] = value;
        } catch { /* Missing, malformed or unavailable quotes remain null. */ }
      }
    }
    await Promise.all(Array.from({ length: Math.min(8, assets.length) }, () => worker()));
    return quotes;
  };
}
