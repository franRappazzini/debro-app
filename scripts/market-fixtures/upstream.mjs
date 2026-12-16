// Used as a Node preload only in the isolated production-mode fixture.
import "../auth-fixtures/offline-jwks.mjs";
import { appendFileSync, readFileSync } from "node:fs";

const baseFetch = globalThis.fetch;
const registry = JSON.parse(readFileSync("lib/market-data/verified-assets.snapshot.json", "utf8"));
const assets = new Map(registry.map(asset => [asset.mint, asset]));
const references = new Map([
  ["So11111111111111111111111111111111111111112", 9],
  ["EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", 6],
]);
globalThis.fetch = (input, init) => {
  const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
  if (url.hostname.endsWith(".coingecko.com")) {
    appendFileSync(process.env.FIXTURE_LOG, "coingecko\n");
    if (url.pathname.endsWith("/coins/markets")) return Promise.resolve(Response.json(registry.map(asset => ({
      id: asset.coinGeckoId, name: asset.name, current_price: 83, price_change_percentage_24h: 6,
      price_change_percentage_7d_in_currency: 9,
    }))));
    return Promise.resolve(Response.json(url.pathname.includes("/rwas/") ? [] : { data: [] }));
  }
  if (url.origin !== "https://api.jup.ag") return baseFetch(input, init);
  if (!["/price/v3", "/tokens/v2/search"].includes(url.pathname)) throw new Error("Unexpected Jupiter route");
  const price = url.pathname === "/price/v3";
  const mints = url.searchParams.get(price ? "ids" : "query").split(",");
  const { mode } = JSON.parse(readFileSync(process.env.FIXTURE_STATE, "utf8"));
  appendFileSync(process.env.FIXTURE_LOG, `${price ? "price" : "tokens"}:${mints.length}:${mode}\n`);
  if (mode === "429") return Promise.resolve(new Response(null, { status: 429, headers: { "Retry-After": "30" } }));
  if (mode === "error") return Promise.resolve(new Response(null, { status: 502 }));
  // Keep one exact-mint row absent in both datasets.
  const select = mints.filter(mint => assets.get(mint)?.assetId !== "abbvx");
  return Promise.resolve(Response.json(price ? Object.fromEntries(select.map(mint => [mint, {
    usdPrice: 127.125, decimals: assets.get(mint)?.decimals ?? references.get(mint),
    blockId: 1234, priceChange24h: 0, liquidity: 960, createdAt: "2026-01-01T00:00:00Z",
  }])) : select.map(mint => ({
    id: mint, decimals: assets.get(mint)?.decimals, tokenProgram: assets.get(mint)?.tokenProgram,
    name: "Provider display alias", liquidity: 987, mcap: 654, updatedAt: "2026-01-01T00:00:00Z",
  }))));
};
