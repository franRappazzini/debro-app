import { endpoints, object, type Asset } from "./catalog.mts";
import { referencePriceMs, stalePriceMs } from "./view.mts";
export type PriceIdentity = Pick<Asset, "id" | "issuerId" | "ticker" | "mint">;
export type ReferenceQuote = PriceIdentity & { priceUsd: number | null; receivedAt: number | null };
type Cached = { quote: ReferenceQuote | null; retryAt: number; failures: number };
const retryMs = 5_000, maxRetryMs = 20_000, maxFailures = 3;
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
  const cache = new Map<string, Cached>();
  const pending = new Map<string, Promise<ReferenceQuote>>();
  function retained(cached: Cached | undefined, at: number, window: number): ReferenceQuote | null {
    const quote = cached?.quote;
    if (!quote || quote.priceUsd === null || quote.receivedAt === null) return null;
    return at - quote.receivedAt < window ? quote : null;
  }
  return async function getPrices(assets: readonly Asset[]): Promise<ReferenceQuote[]> {
    if (assets.length > 25) throw new Error("Price batch exceeds limit");
    const empty = (asset: Asset): ReferenceQuote => ({ id: asset.id, issuerId: asset.issuerId, ticker: asset.ticker, mint: asset.mint, priceUsd: null, receivedAt: null });
    const result = assets.map(empty), signal = AbortSignal.timeout(8_000);
    let index = 0;
    async function load(asset: Asset) {
      if (asset.verification !== "verified") return empty(asset);
      const key = JSON.stringify([asset.issuerId, asset.ticker, asset.mint]);
      const cached = cache.get(key), at = now();
      // A still-current observation is used directly; a temporarily unavailable
      // upstream keeps the last genuine observation visible within the bounded
      // informational window instead of erasing it on one failed refresh.
      if (retained(cached, at, referencePriceMs)) return cached!.quote!;
      if (at < (cached?.retryAt ?? 0)) return retained(cached, at, stalePriceMs) ?? empty(asset);
      const inFlight = pending.get(key);
      if (inFlight) return inFlight;
      const request = (async () => {
        let quote: ReferenceQuote | null = null;
        try {
          const response = await fetcher(`${endpoints[environment]}/public/assets/${encodeURIComponent(asset.ticker)}/price-data`, {
            headers: { Accept: "application/json" }, cache: "no-store", redirect: "error",
            signal: AbortSignal.any([signal, AbortSignal.timeout(4_000)]),
          });
          if (response.ok) {
            if (!/^application\/json(?:;|$)/iu.test(response.headers.get("content-type") ?? "")) throw new Error("Invalid content type");
            const priceUsd = parseUsdQuote(await response.json());
            if (priceUsd !== null) quote = { ...empty(asset), priceUsd, receivedAt: now() };
          }
        } catch { /* Optional display data; never poison catalog availability. */ }
        let previous: ReferenceQuote | null = null;
        if (quote) {
          cache.set(key, { quote, retryAt: 0, failures: 0 });
        } else {
          previous = retained(cache.get(key), now(), stalePriceMs);
          const failures = Math.min((cache.get(key)?.failures ?? 0) + 1, maxFailures);
          cache.set(key, { quote: previous, retryAt: now() + Math.min(retryMs * 2 ** (failures - 1), maxRetryMs), failures });
        }
        if (cache.size > 1_000) cache.delete(cache.keys().next().value!);
        return quote ?? previous ?? empty(asset);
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
