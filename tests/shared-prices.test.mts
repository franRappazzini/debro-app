import assert from "node:assert/strict";
import test from "node:test";
import { QueryClient } from "@tanstack/react-query";
import { priceOptions, currentPrice } from "../lib/data/prices.mts";
import { clearPrivateQueries } from "../lib/data/queries.mts";
const apple = { id: "aaplx", issuerId: "issuer-a", ticker: "AAPLx", mint: "exact-devnet-mint" };
const spy = { id: "spyx", issuerId: "issuer-s", ticker: "SPYx", mint: "another-exact-mint" };

test("per-identity price queries batch requests and reuse a table price on detail", async () => {
  const original = globalThis.fetch, client = new QueryClient(); let requests = 0;
  try {
    globalThis.fetch = async (url) => {
      requests++;
      assert.equal(new URL(String(url), "https://test.invalid").searchParams.getAll("asset").length, 2);
      const now = Date.now();
      return Response.json({ currency: "USD", indicative: true, checkedAt: now, quotes: [apple, spy].map(asset => ({ ...asset, receivedAt: now, priceUsd: 100 })) });
    };
    const [a, s] = await Promise.all([client.fetchQuery(priceOptions(client, apple)), client.fetchQuery(priceOptions(client, spy))]);
    assert.equal(currentPrice(a, Date.now()), 100); assert.equal(currentPrice(s, Date.now()), 100);
    await client.fetchQuery(priceOptions(client, apple));
    assert.equal(requests, 1);
    assert.equal(priceOptions(client, apple).staleTime, 15_000); assert.equal(priceOptions(client, apple).gcTime, 300_000);
    assert.notDeepEqual(priceOptions(client, apple).queryKey, priceOptions(client, { ...apple, mint: "changed-mint" }).queryKey);
  } finally { globalThis.fetch = original; clearPrivateQueries(client); }
});

test("expired, null, mismatched and malformed observations never display as current", async () => {
  const original = globalThis.fetch, client = new QueryClient();
  try {
    for (const patch of [{ mint: "wrong" }, { issuerId: "wrong" }, { ticker: "wrong" }, { priceUsd: -1 }, { priceUsd: "100" }, { receivedAt: null }, { receivedAt: Date.now() - 30_000 }]) {
      clearPrivateQueries(client);
      globalThis.fetch = async () => Response.json({ currency: "USD", indicative: true, checkedAt: Date.now(), quotes: [{ ...apple, priceUsd: 100, receivedAt: Date.now(), ...patch }] });
      const quote = await client.fetchQuery(priceOptions(client, apple));
      assert.equal(currentPrice(quote, Date.now()), null);
    }
    assert.equal(currentPrice({ ...apple, priceUsd: 100, receivedAt: 1000, expiresAt: 31_000 }, 31_000), null);
  } finally { globalThis.fetch = original; clearPrivateQueries(client); }
});

test("clearing a session aborts all consumers of a shared price batch", async () => {
  const original = globalThis.fetch, client = new QueryClient(); let signal: AbortSignal | null | undefined;
  try {
    globalThis.fetch = (_url, init) => { signal = init?.signal; return new Promise((_resolve, reject) => signal?.addEventListener("abort", () => reject(Error("aborted")))); };
    const pending = [apple, spy].map(asset => client.fetchQuery(priceOptions(client, asset)).catch(() => null));
    await new Promise(resolve => setTimeout(resolve, 20));
    clearPrivateQueries(client); assert.equal(signal?.aborted, true);
    await Promise.all(pending);
    assert.equal(client.getQueryCache().getAll().length, 0);
  } finally { globalThis.fetch = original; clearPrivateQueries(client); }
});


test("price refreshes in separate timer tasks still share one bounded batch", async () => {
  const original = globalThis.fetch, client = new QueryClient(); let requests = 0;
  try {
    globalThis.fetch = async () => { requests++; const now = Date.now(); return Response.json({ currency: "USD", indicative: true, checkedAt: now, quotes: [apple, spy].map(asset => ({ ...asset, receivedAt: now, priceUsd: 100 })) }); };
    const first = client.fetchQuery(priceOptions(client, apple));
    await new Promise(resolve => setTimeout(resolve, 1));
    const second = client.fetchQuery(priceOptions(client, spy));
    await Promise.all([first, second]); assert.equal(requests, 1);
  } finally { globalThis.fetch = original; clearPrivateQueries(client); }
});
