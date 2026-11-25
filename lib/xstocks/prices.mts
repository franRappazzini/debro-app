import { endpoints, object, type Asset } from "./catalog.mts";
import { referencePriceMs } from "./view.mts";
export type PriceIdentity = Pick<Asset, "id" | "issuerId" | "ticker" | "mint">;
export type ReferenceQuote = PriceIdentity & { priceUsd: number | null; receivedAt: number | null };
export function parseUsdQuote(value: unknown): number | null {
  try {
    const { quote } = object(value);
    return typeof quote === "number" && Number.isFinite(quote) && quote >= 0 ? quote : null;
  } catch { return null; }
}
export function readPriceIds(params: URLSearchParams): string[] | null {
  const ids = params.getAll("asset");
  if (!ids.length || ids.length > 25 || ids.some(id => !/^[a-z0-9][a-z0-9._-]{0,63}$/u.test(id))) return null;
  return [...new Set(ids)];
}
export function createPriceClient({ environment, fetcher = fetch, now = Date.now }: {
  environment: keyof typeof endpoints; fetcher?: typeof fetch; now?: () => number;
}) {
  if (environment !== "stage" && environment !== "development") throw new Error("Unsupported xStocks environment");
  const cache = new Map<string, { quote: ReferenceQuote; expiresAt: number }>();
  const pending = new Map<string, Promise<ReferenceQuote>>();
  return async function getPrices(assets: readonly Asset[]): Promise<ReferenceQuote[]> {
    if (assets.length > 25) throw new Error("Price batch exceeds limit");
    const empty = (asset: Asset): ReferenceQuote => ({ id: asset.id, issuerId: asset.issuerId, ticker: asset.ticker, mint: asset.mint, priceUsd: null, receivedAt: null });
    const result = assets.map(empty), signal = AbortSignal.timeout(8_000);
    let index = 0;
    async function load(asset: Asset) {
      if (asset.verification !== "verified") return empty(asset);
      const key = JSON.stringify([asset.issuerId, asset.ticker, asset.mint]);
      const cached = cache.get(key);
      if (cached && now() < cached.expiresAt) return cached.quote;
      const inFlight = pending.get(key);
      if (inFlight) return inFlight;
      const request = (async () => {
        let quote = empty(asset);
        try {
          const response = await fetcher(`${endpoints[environment]}/public/assets/${encodeURIComponent(asset.ticker)}/price-data`, {
            headers: { Accept: "application/json" }, cache: "no-store", redirect: "error",
            signal: AbortSignal.any([signal, AbortSignal.timeout(4_000)]),
          });
          if (response.ok) {
            const priceUsd = parseUsdQuote(await response.json());
            if (priceUsd !== null) quote = { ...quote, priceUsd, receivedAt: now() };
          }
        } catch { /* Optional display data; never poison catalog availability. */ }
        cache.set(key, { quote, expiresAt: now() + (quote.priceUsd === null ? 5_000 : referencePriceMs) });
        if (cache.size > 1_000) cache.delete(cache.keys().next().value!);
        return quote;
      })().finally(() => pending.delete(key));
      pending.set(key, request);
      return request;
    }
    await Promise.all(Array.from({ length: Math.min(4, assets.length) }, async () => {
      while (!signal.aborted) {
        const current = index++;
        if (current >= assets.length) break;
        result[current] = await load(assets[current]);
      }
    }));
    return result;
  };
}
