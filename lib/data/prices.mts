import { queryOptions, type QueryClient } from "@tanstack/react-query";
import type { PriceIdentity, ReferenceQuote } from "../xstocks/prices.mts";
import { referencePriceExpiry } from "../xstocks/view.mts";
import { privateJson } from "./queries.mts";
export type DisplayQuote = ReferenceQuote & { expiresAt: number };
type Pending = { asset: PriceIdentity; signal: AbortSignal; resolve: (quote: DisplayQuote | null) => void; reject: (error: unknown) => void };
// Queues belong to a session's QueryClient, never to a user-independent cache.
const queues = new WeakMap<QueryClient, Pending[]>();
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
    queue.push({ asset, signal, resolve, reject });
  });
}
async function load(pending: Pending[]) {
  const controller = new AbortController();
  const abort = () => { if (pending.every(item => item.signal.aborted)) controller.abort(); };
  for (const item of pending) item.signal.addEventListener("abort", abort);
  abort();
  try {
    if (controller.signal.aborted) throw new Error("Cancelled");
    const active = pending.filter(item => !item.signal.aborted);
    const params = new URLSearchParams(active.map(item => ["asset", item.asset.id]));
    const startedAt = Date.now();
    const payload = await privateJson(`/api/assets/prices?${params}`, controller.signal);
    if (payload.currency !== "USD" || payload.indicative !== true || !Number.isFinite(payload.checkedAt) || !Array.isArray(payload.quotes)) throw new Error("Invalid indicative prices");
    for (const item of pending) {
      const matches = payload.quotes.filter((quote: ReferenceQuote) => quote &&
        item.asset.id === quote.id && item.asset.issuerId === quote.issuerId && item.asset.mint === quote.mint && item.asset.ticker === quote.ticker &&
        (quote.priceUsd === null || typeof quote.priceUsd === "number" && Number.isFinite(quote.priceUsd) && quote.priceUsd >= 0) &&
        (quote.receivedAt === null || typeof quote.receivedAt === "number" && Number.isFinite(quote.receivedAt)));
      const quote: ReferenceQuote | undefined = matches.length === 1 ? matches[0] : undefined;
      // Subtract the full request duration conservatively. A delayed response
      // cannot extend an observation's existing server TTL on the client.
      item.resolve(quote && !item.signal.aborted ? { ...quote, expiresAt: referencePriceExpiry(quote.receivedAt, payload.checkedAt, startedAt) } : null);
    }
  } catch (error) { for (const item of pending) item.reject(error); }
  finally { for (const item of pending) item.signal.removeEventListener("abort", abort); }
}
export function priceOptions(client: QueryClient, asset: PriceIdentity) {
  return queryOptions({
    queryKey: ["private", "indicative-usd", asset.id, asset.issuerId, asset.ticker, asset.mint],
    queryFn: ({ signal }) => enqueue(client, asset, signal),
    staleTime: 15_000, gcTime: 5 * 60_000, retry: false,
    refetchOnWindowFocus: false, refetchOnReconnect: false,
  });
}
// Cached values remain useful only until observation expiry, independently of
// query staleTime, polling, failed refreshes or a remounted detail component.
export function currentPrice(quote: DisplayQuote | null | undefined, now: number) {
  return quote && quote.receivedAt !== null && now < quote.expiresAt ? quote.priceUsd : null;
}
export function priceClock() { return Date.now(); }
