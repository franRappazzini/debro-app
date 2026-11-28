import assert from "node:assert/strict";
import test from "node:test";
import { createPriceClient, parseUsdQuote, readPriceIds } from "../lib/xstocks/prices.mts";
import { parseAsset, type Asset } from "../lib/xstocks/catalog.mts";
import { referencePriceExpiry, referencePriceMs, stalePriceMs } from "../lib/xstocks/view.mts";
import { fixtures } from "../scripts/xstocks-fixtures/offline-catalog.mjs";
const apple: Asset = { ...parseAsset(fixtures[0]), verification: "verified" };
const other: Asset = { ...apple, id: "brk.bx", ticker: "BRK.Bx", issuerId: "other-issuer", mint: "So11111111111111111111111111111111111111112" };
test("accepts finite nonnegative USD quotes only, with no invented percentage change", () => {
  assert.equal(parseUsdQuote({ quote: 353.085 }), 353.085);
  assert.equal(parseUsdQuote({ quote: 0 }), 0);
  for (const value of [null, {}, { quote: null }, { quote: "353" }, { quote: -1 }, { quote: Infinity }, { quote: NaN }]) assert.equal(parseUsdQuote(value), null);
});
test("batches are bounded and IDs cannot inject paths; duplicate request IDs are collapsed", () => {
  assert.deepEqual(readPriceIds(new URLSearchParams("asset=brk.bx&asset=split_test&asset=brk.bx")), ["brk.bx", "split_test"]);
  for (const params of ["", "asset=..", "asset=a%2Fb", "asset=a?b", Array(26).fill("asset=aaplx").join("&")]) assert.equal(readPriceIds(new URLSearchParams(params)), null);
});
test("uses exact Stage symbol endpoints, caches by issuer/mint identity and expires observations", async () => {
  let calls = 0, now = 1_000;
  const get = createPriceClient({ environment: "stage", now: () => now, fetcher: async (url, options) => {
    calls++; assert.equal(String(url), "https://api.stage.backed.fi/api/v2/public/assets/AAPLx/price-data");
    assert.equal(options?.cache, "no-store"); assert.equal(options?.redirect, "error");
    return Response.json({ quote: 353.085 });
  } });
  const [a, b] = await Promise.all([get([apple]), get([apple])]);
  assert.equal(calls, 1); assert.equal(a[0].priceUsd, 353.085); assert.equal(a[0].receivedAt, now); assert.deepEqual(a, b);
  await get([apple]); assert.equal(calls, 1);
  await get([{ ...apple, issuerId: "replacement" }]); assert.equal(calls, 2);
  await get([{ ...apple, mint: other.mint }]); assert.equal(calls, 3);
  await get([{ ...apple, ticker: "AAPL-Y" }]); assert.equal(calls, 4);
  now += 30_000; await get([apple]); assert.equal(calls, 5);
  await assert.rejects(get(Array(26).fill(apple)));
});
test("missing, failed, malformed or unverified prices do not poison other assets", async () => {
  for (const fail of [async () => new Response("rate limited", { status: 429 }), async () => new Response("bad json"), async () => { throw new Error("offline"); }, async () => Response.json({ quote: null })]) {
    const get = createPriceClient({ environment: "stage", fetcher: async url => String(url).includes("AAPLx") ? Response.json({ quote: 353.085 }) : fail() });
    const result = await get([apple, other]);
    assert.equal(result[0].priceUsd, 353.085); assert.equal(result[1].priceUsd, null); assert.equal(result[1].receivedAt, null);
  }
  let calls = 0;
  const get = createPriceClient({ environment: "stage", fetcher: async () => { calls++; throw new Error("not expected"); } });
  assert.equal((await get([{ ...apple, verification: "unavailable" }]))[0].priceUsd, null); assert.equal(calls, 0);
});
test("limits concurrent upstream lookups and preserves asset ordering", async () => {
  let active = 0, peak = 0;
  const get = createPriceClient({ environment: "stage", fetcher: async () => {
    active++; peak = Math.max(peak, active); await new Promise(resolve => setTimeout(resolve, 5)); active--;
    return Response.json({ quote: 1 });
  } });
  const assets = Array.from({ length: 9 }, (_, index) => ({ ...apple, issuerId: `issuer-${index}`, id: `a${index}`, ticker: `A${index}` }));
  assert.deepEqual((await get(assets)).map(quote => quote.id), assets.map(asset => asset.id)); assert.ok(peak <= 4);
});

test("client expiry accounts for server cache age without assuming synchronized device clocks", () => {
  assert.equal(referencePriceExpiry(1_000, 21_000, 999_000), 1_009_000);
  assert.equal(referencePriceExpiry(1_000, 40_000, 999_000), 999_000);
  assert.equal(referencePriceExpiry(null, 21_000, 999_000), 999_000);
});

test("a transient failed refresh keeps the genuine observation and backs off", async () => {
  let now = 1_000, calls = 0, fail = false;
  const get = createPriceClient({ environment: "stage", now: () => now, fetcher: async () => {
    calls++;
    if (fail) throw new Error("offline");
    return Response.json({ quote: 100 });
  } });
  const first = (await get([apple]))[0];
  assert.equal(first.priceUsd, 100); assert.equal(first.receivedAt, 1_000);
  fail = true; now += referencePriceMs;
  const kept = (await get([apple]))[0];
  assert.equal(calls, 2); assert.equal(kept.priceUsd, 100); assert.equal(kept.receivedAt, 1_000);
  now += 1_000; await get([apple]); assert.equal(calls, 2);
  now += 4_000; fail = false;
  const refreshed = (await get([apple]))[0];
  assert.equal(calls, 3); assert.equal(refreshed.priceUsd, 100); assert.equal(refreshed.receivedAt, 36_000);
});

test("a retained observation disappears at the bounded stale display deadline", async () => {
  let now = 1_000, valid = true;
  const get = createPriceClient({ environment: "stage", now: () => now, fetcher: async () =>
    valid ? Response.json({ quote: 100 }) : Response.json({ quote: null }) });
  assert.equal((await get([apple]))[0].priceUsd, 100);
  valid = false; now += stalePriceMs - 1;
  assert.equal((await get([apple]))[0].priceUsd, 100);
  now += 1;
  const expired = (await get([apple]))[0];
  assert.equal(expired.priceUsd, null); assert.equal(expired.receivedAt, null);
});

test("malformed, wrong-type and HTTP-failed quote payloads remain unavailable", async () => {
  const failures: Array<() => Promise<Response>> = [
    async () => Response.json({ quote: null }),
    async () => Response.json({ quote: "100" }),
    async () => Response.json({ quote: 100, unexpected: true }, { status: 500 }),
    async () => new Response(JSON.stringify({ quote: 100 }), { status: 200, headers: { "content-type": "text/html" } }),
    async () => new Response("not json", { status: 200, headers: { "content-type": "application/json" } }),
    async () => { throw new Error("offline"); },
  ];
  for (const fail of failures) {
    const get = createPriceClient({ environment: "stage", fetcher: fail });
    const quote = (await get([apple]))[0];
    assert.equal(quote.priceUsd, null); assert.equal(quote.receivedAt, null);
    assert.deepEqual({ id: quote.id, issuerId: quote.issuerId, ticker: quote.ticker, mint: quote.mint },
      { id: apple.id, issuerId: apple.issuerId, ticker: apple.ticker, mint: apple.mint });
  }
});

test("failed refreshes back off at 5s, 10s, then cap at 20s", async () => {
  let now = 1_000, calls = 0;
  const get = createPriceClient({ environment: "stage", now: () => now, fetcher: async () => {
    calls++;
    throw new Error("offline");
  } });
  const steps: ReadonlyArray<readonly [number, number]> = [
    [1_000, 1], [5_999, 1], [6_000, 2], [15_999, 2], [16_000, 3],
    [35_999, 3], [36_000, 4], [55_999, 4], [56_000, 5], [75_999, 5], [76_000, 6],
  ];
  for (const [time, expected] of steps) {
    now = time;
    await get([apple]);
    assert.equal(calls, expected, `unexpected fetch count at ${time}ms`);
  }
});

test("the exact-identity cache evicts its oldest entry beyond 1,000 observations", async () => {
  let calls = 0;
  const get = createPriceClient({ environment: "stage", fetcher: async () => {
    calls++;
    return Response.json({ quote: 100 });
  } });
  const assets = Array.from({ length: 1_001 }, (_, index) => ({ ...apple,
    id: `asset-${index}`, issuerId: `issuer-${index}`, ticker: `T${index}x`, mint: `mint-${index}` }));
  for (let index = 0; index < assets.length; index += 25) await get(assets.slice(index, index + 25));
  assert.equal(calls, 1_001);
  await get([assets[0]]);
  assert.equal(calls, 1_002, "the evicted oldest identity must be fetched again");
  await get([assets[1_000]]);
  assert.equal(calls, 1_002, "a still-cached identity must not be fetched again");
});
