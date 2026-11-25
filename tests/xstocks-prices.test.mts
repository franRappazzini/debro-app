import assert from "node:assert/strict";
import test from "node:test";
import { createPriceClient, parseUsdQuote, readPriceIds } from "../lib/xstocks/prices.mts";
import { parseAsset, type Asset } from "../lib/xstocks/catalog.mts";
import { referencePriceExpiry } from "../lib/xstocks/view.mts";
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
  now += 30_000; await get([apple]); assert.equal(calls, 4);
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
