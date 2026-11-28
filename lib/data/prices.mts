import { queryOptions, type QueryClient } from "@tanstack/react-query";
import type { PriceIdentity, ReferenceQuote } from "../xstocks/prices.mts";
import { referencePriceExpiry, referencePriceMs, stalePriceExpiry, stalePriceMs, type PriceSource } from "../xstocks/view.mts";
import { privateJson } from "./queries.mts";
export type DisplayQuote = ReferenceQuote & { expiresAt: number; staleUntil?: number; source?: PriceSource };
export type PriceFreshness = "fresh" | "stale" | "unavailable";
type Pending = { client: QueryClient; asset: PriceIdentity; signal: AbortSignal; resolve: (quote: DisplayQuote | null) => void; reject: (error: unknown) => void };
// Queues belong to a session's QueryClient, never to a user-independent cache.
const queues = new WeakMap<QueryClient, Pending[]>();
export function priceKey(asset: PriceIdentity) {
  return ["private", "indicative-usd", asset.id, asset.issuerId, asset.ticker, asset.mint] as const;
}
function enqueue(client: QueryClient, asset: PriceIdentity, signal: AbortSignal): Promise<DisplayQuote | null> {
  return new Promise((resolve, reject) => {
    let queue = queues.get(client);
    if (!queue) {
      queue = []; queues.set(client, queue);
      // Timer-based polling observers run in separate browser tasks. A short
      // window coalesces those tasks as well as the initial synchronous load.
      setTimeout(() => {
        const pending = queues.get(client) ?? [];
        queues.delete(client);
        for (let index = 0; index < pending.length; index += 25) void load(pending.slice(index, index + 25));
      }, 10);
    }
    queue.push({ client, asset, signal, resolve, reject });
  });
}
async function load(pending: Pending[]) {
  const controller = new AbortController();
  const abort = () => { if (pending.every(item => item.signal.aborted)) controller.abort(); };
  for (const item of pending) item.signal.addEventListener("abort", abort);
  abort();
  const client = pending[0]?.client;
  try {
    if (controller.signal.aborted) throw new Error("Cancelled");
    const active = pending.filter(item => !item.signal.aborted);
    const params = new URLSearchParams(active.map(item => ["asset", item.asset.id]));
    const startedAt = Date.now();
    const payload = await privateJson(`/api/assets/prices?${params}`, controller.signal);
    if (payload.currency !== "USD" || payload.indicative !== true ||
        (payload.source !== "stage" && payload.source !== "development") ||
        !Number.isFinite(payload.checkedAt) || !Array.isArray(payload.quotes)) throw new Error("Invalid indicative prices");
    for (const item of pending) {
      const previous = retained(client, item.asset, startedAt);
      const matches = payload.quotes.filter((quote: ReferenceQuote) => quote &&
        item.asset.id === quote.id && item.asset.issuerId === quote.issuerId && item.asset.mint === quote.mint && item.asset.ticker === quote.ticker &&
        (quote.priceUsd === null || typeof quote.priceUsd === "number" && Number.isFinite(quote.priceUsd) && quote.priceUsd >= 0) &&
        (quote.receivedAt === null || typeof quote.receivedAt === "number" && Number.isFinite(quote.receivedAt)));
      const quote: ReferenceQuote | undefined = matches.length === 1 ? matches[0] : undefined;
      if (!quote || quote.priceUsd === null || quote.receivedAt === null || stalePriceExpiry(quote.receivedAt, payload.checkedAt, startedAt) <= startedAt) {
        // A null/unavailable/mismatched refresh cannot erase an observation
        // that the same session still holds within its bounded window.
        item.resolve(!item.signal.aborted ? previous : null);
        continue;
      }
      item.resolve(!item.signal.aborted ? { ...quote,
        expiresAt: referencePriceExpiry(quote.receivedAt, payload.checkedAt, startedAt),
        staleUntil: stalePriceExpiry(quote.receivedAt, payload.checkedAt, startedAt), source: payload.source } : null);
    }
  } catch (error) { for (const item of pending) item.reject(error); }
  finally { for (const item of pending) item.signal.removeEventListener("abort", abort); }
}
function retained(client: QueryClient | undefined, asset: PriceIdentity, now: number): DisplayQuote | null {
  const quote = client?.getQueryData<DisplayQuote>(priceKey(asset));
  if (!quote || quote.id !== asset.id || quote.issuerId !== asset.issuerId || quote.ticker !== asset.ticker || quote.mint !== asset.mint ||
      quote.priceUsd === null || !Number.isFinite(quote.priceUsd) || quote.receivedAt === null || !Number.isFinite(quote.receivedAt) ||
      now >= (quote.staleUntil ?? quote.expiresAt)) return null;
  return quote;
}
export function priceOptions(client: QueryClient, asset: PriceIdentity) {
  return queryOptions({
    queryKey: priceKey(asset),
    queryFn: ({ signal }) => enqueue(client, asset, signal),
    staleTime: 15_000, gcTime: 5 * 60_000, retry: false,
    refetchInterval: 15_000,
  });
}
export function priceFreshness(quote: DisplayQuote | null | undefined, now: number): PriceFreshness {
  if (!quote || quote.priceUsd === null || quote.receivedAt === null || now >= (quote.staleUntil ?? quote.expiresAt)) return "unavailable";
  return now < quote.expiresAt ? "fresh" : "stale";
}
// Age is derived from the same skew-adjusted deadline used for expiry. It never
// subtracts a server timestamp from a device clock, so a moved device clock
// cannot make a recently observed quote look old or brand new.
export function priceAgeMs(quote: DisplayQuote | null | undefined, now: number): number | null {
  if (!quote || quote.priceUsd === null || quote.receivedAt === null) return null;
  const staleUntil = quote.staleUntil;
  const hasStaleUntil = typeof staleUntil === "number" && Number.isFinite(staleUntil);
  const deadline = hasStaleUntil ? staleUntil! : quote.expiresAt;
  if (!Number.isFinite(deadline)) return null;
  const window = hasStaleUntil ? stalePriceMs : referencePriceMs;
  return Math.max(0, window - (deadline - now));
}
// Cached values remain useful only until observation expiry, independently of
// query staleTime, polling, failed refreshes or a remounted detail component.
export function currentPrice(quote: DisplayQuote | null | undefined, now: number) {
  return priceFreshness(quote, now) === "unavailable" ? null : quote!.priceUsd;
}
export function priceClock() { return Date.now(); }
