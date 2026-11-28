import assert from "node:assert/strict";
import test from "node:test";
import { QueryClient } from "@tanstack/react-query";
import { priceOptions, currentPrice, priceFreshness, priceAgeMs, priceKey } from "../lib/data/prices.mts";
import { clearPrivateQueries, SessionRejected } from "../lib/data/queries.mts";
const apple = { id: "aaplx", issuerId: "issuer-a", ticker: "AAPLx", mint: "exact-devnet-mint" };
const spy = { id: "spyx", issuerId: "issuer-s", ticker: "SPYx", mint: "another-exact-mint" };

test("per-identity price queries batch requests and reuse a table price on detail", async () => {
  const original = globalThis.fetch, client = new QueryClient(); let requests = 0;
  try {
    globalThis.fetch = async (url) => {
      requests++;
      assert.equal(new URL(String(url), "https://test.invalid").searchParams.getAll("asset").length, 2);
      const now = Date.now();
      return Response.json({ currency: "USD", indicative: true, source: "stage", checkedAt: now, quotes: [apple, spy].map(asset => ({ ...asset, receivedAt: now, priceUsd: 100 })) });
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
    for (const patch of [{ mint: "wrong" }, { issuerId: "wrong" }, { ticker: "wrong" }, { priceUsd: -1 }, { priceUsd: "100" }, { receivedAt: null }, { receivedAt: Date.now() - 301_000 }]) {
      clearPrivateQueries(client);
      globalThis.fetch = async () => Response.json({ currency: "USD", indicative: true, source: "stage", checkedAt: Date.now(), quotes: [{ ...apple, priceUsd: 100, receivedAt: Date.now(), ...patch }] });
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
    globalThis.fetch = async () => { requests++; const now = Date.now(); return Response.json({ currency: "USD", indicative: true, source: "stage", checkedAt: now, quotes: [apple, spy].map(asset => ({ ...asset, receivedAt: now, priceUsd: 100 })) }); };
    const first = client.fetchQuery(priceOptions(client, apple));
    await new Promise(resolve => setTimeout(resolve, 1));
    const second = client.fetchQuery(priceOptions(client, spy));
    await Promise.all([first, second]); assert.equal(requests, 1);
  } finally { globalThis.fetch = original; clearPrivateQueries(client); }
});

test("a valid authenticated response maps exact identity, source and freshness", async () => {
  const original = globalThis.fetch, client = new QueryClient();
  try {
    let init: RequestInit | undefined;
    globalThis.fetch = async (_url, options) => {
      init = options;
      const now = Date.now();
      return Response.json({ currency: "USD", indicative: true, source: "stage", checkedAt: now, quotes: [{ ...apple, priceUsd: 100, receivedAt: now }] });
    };
    const quote = await client.fetchQuery(priceOptions(client, apple));
    assert.equal(init?.credentials, "same-origin"); assert.equal(init?.cache, "no-store");
    assert.equal(quote?.source, "stage"); assert.equal(quote?.priceUsd, 100);
    assert.equal(priceFreshness(quote, Date.now()), "fresh");
    assert.deepEqual(priceKey(apple), ["private", "indicative-usd", apple.id, apple.issuerId, apple.ticker, apple.mint]);
  } finally { globalThis.fetch = original; clearPrivateQueries(client); }
});

test("an unavailable refresh preserves the last observation until the session is cleared", async () => {
  const original = globalThis.fetch, client = new QueryClient();
  try {
    globalThis.fetch = async () => {
      const now = Date.now();
      return Response.json({ currency: "USD", indicative: true, source: "stage", checkedAt: now, quotes: [{ ...apple, priceUsd: 100, receivedAt: now }] });
    };
    const first = await client.fetchQuery(priceOptions(client, apple));
    globalThis.fetch = async () => Response.json({ currency: "USD", indicative: true, source: "stage", checkedAt: Date.now(), quotes: [{ ...apple, priceUsd: null, receivedAt: null }] });
    await client.invalidateQueries({ queryKey: priceKey(apple) });
    const retained = await client.fetchQuery(priceOptions(client, apple));
    assert.equal(currentPrice(retained, Date.now()), 100);
    assert.equal(retained?.receivedAt, first?.receivedAt);
    assert.equal(retained?.expiresAt, first?.expiresAt);
    clearPrivateQueries(client);
    assert.equal(client.getQueryCache().getAll().length, 0);
  } finally { globalThis.fetch = original; clearPrivateQueries(client); }
});

test("a cached observation with a mismatched identity is never preserved", async () => {
  const original = globalThis.fetch, client = new QueryClient();
  try {
    const now = Date.now();
    client.setQueryData(priceKey(apple), { ...apple, mint: "replacement", priceUsd: 100, receivedAt: now, expiresAt: now + 30_000, staleUntil: now + 300_000 });
    globalThis.fetch = async () => Response.json({ currency: "USD", indicative: true, source: "stage", checkedAt: Date.now(), quotes: [] });
    await client.invalidateQueries({ queryKey: priceKey(apple) });
    const quote = await client.fetchQuery(priceOptions(client, apple));
    assert.equal(currentPrice(quote, Date.now()), null);
  } finally { globalThis.fetch = original; clearPrivateQueries(client); }
});

test("stale quotes remain informational with an explicit status and bounded expiry", async () => {
  const original = globalThis.fetch, client = new QueryClient(), checkedAt = Date.now();
  try {
    globalThis.fetch = async () => Response.json({ currency: "USD", indicative: true, source: "stage", checkedAt,
      quotes: [{ ...apple, priceUsd: 100, receivedAt: checkedAt - 60_000 }] });
    const quote = await client.fetchQuery(priceOptions(client, apple));
    const after = Date.now();
    assert.equal(priceFreshness(quote, after), "stale");
    assert.equal(currentPrice(quote, after), 100);
    assert.ok(quote!.expiresAt <= after && quote!.staleUntil! > after);
    assert.equal(priceFreshness(quote, quote!.staleUntil!), "unavailable");
    assert.equal(currentPrice(quote, quote!.staleUntil!), null);
  } finally { globalThis.fetch = original; clearPrivateQueries(client); }
});

test("displayed age comes from the server-adjusted deadline, not device clock reading of receivedAt", async () => {
  const original = globalThis.fetch;
  try {
    for (const offset of [-600_000, 600_000]) {
      const client = new QueryClient(), startedAt = Date.now(), checkedAt = startedAt + offset;
      try {
        globalThis.fetch = async () => Response.json({ currency: "USD", indicative: true, source: "stage", checkedAt,
          quotes: [{ ...apple, priceUsd: 100, receivedAt: checkedAt - 30_000 }] });
        const quote = await client.fetchQuery(priceOptions(client, apple));
        assert.equal(quote?.receivedAt, checkedAt - 30_000);
        assert.equal(priceAgeMs(quote, quote!.staleUntil! - 270_000), 30_000);
        const currentAge = priceAgeMs(quote, Date.now());
        assert.ok(currentAge !== null && Math.abs(currentAge - 30_000) < 1_000);
      } finally { clearPrivateQueries(client); }
    }
  } finally { globalThis.fetch = original; }
});

test("authenticated price errors and mismatched response shapes never resolve as quotes", async () => {
  const original = globalThis.fetch, client = new QueryClient();
  try {
    let init: RequestInit | undefined;
    globalThis.fetch = async (_url, options) => { init = options; return Response.json({ error: "unauthorized" }, { status: 401 }); };
    await assert.rejects(client.fetchQuery(priceOptions(client, apple)), SessionRejected);
    assert.equal(init?.credentials, "same-origin");
    client.clear();
    globalThis.fetch = async () => Response.json({ currency: "USD", indicative: true, checkedAt: Date.now(), quotes: [{ ...apple, priceUsd: 100, receivedAt: Date.now() }] });
    await assert.rejects(client.fetchQuery(priceOptions(client, apple)), /Invalid indicative prices/u);
  } finally { globalThis.fetch = original; clearPrivateQueries(client); }
});
