import assert from "node:assert/strict";
import test from "node:test";
import { parseAsset, endpoints, type Asset } from "../lib/xstocks/catalog.mts";
import { createIndicativeUsdQuoteLoader } from "../lib/xstocks/prices.mts";

function token(ticker: string, verified = true): Asset {
  const parsed = parseAsset({
    symbol: ticker, name: ticker, description: "", isin: ticker,
    isTradingHalted: false, underlying: null, deployments: [],
  });
  return { ...parsed, verification: verified ? "verified" : "unavailable" };
}

test("quotes use the same Stage endpoint, are bounded, and exclude unverified tokens", async () => {
  const urls: string[] = [];
  let inflight = 0, peak = 0;
  const fetcher = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    urls.push(url);
    assert.ok(url.startsWith(endpoints.stage + "/public/assets/"));
    assert.ok(url.endsWith("/price-data"));
    assert.equal(init?.redirect, "error");
    assert.equal(init?.cache, "no-store");
    assert.ok(init?.signal);
    inflight++; peak = Math.max(peak, inflight);
    await Promise.resolve();
    inflight--;
    return Response.json({ quote: 125.75 });
  };
  const assets = Array.from({ length: 17 }, (_, i) => token(`TEST${i}x`));
  assets[2] = token("UNVERIFIED", false);
  const quotes = await createIndicativeUsdQuoteLoader("stage", fetcher)(assets);
  assert.equal(quotes.length, assets.length);
  assert.equal(quotes[2], null);
  assert.ok(quotes.every((quote, index) => index === 2 ? quote === null : quote === 125.75));
  assert.equal(urls.length, 16);
  assert.ok(peak <= 8);
  assert.equal(urls[0], endpoints.stage + "/public/assets/TEST0x/price-data");
  assert.ok(urls.every(url => !url.includes("listingCountry")));
});

test("invalid, nonpositive and unavailable price responses do not fabricate USD quotes", async () => {
  const values = [
    Response.json({ quote: null }), Response.json({ quote: "1.5" }),
    Response.json({ quote: 0 }), Response.json({ quote: -1 }),
    Response.json({ quote: 12.5 }), new Response("error", { status: 429 }),
    new Response("not json"), Response.json({ quote: Number.NaN }),
  ];
  let i = 0;
  const fetcher = async () => values[i++];
  const quotes = await createIndicativeUsdQuoteLoader("development", fetcher)(
    Array.from({ length: values.length }, (_, j) => token(`T${j}`)),
  );
  assert.deepEqual(quotes, [null, null, null, null, 12.5, null, null, null]);
  assert.throws(() => createIndicativeUsdQuoteLoader("production" as "stage"));
});
