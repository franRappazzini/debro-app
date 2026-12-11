// Deterministic provider-budget measurement for the issue #256 refresh cadence.
// It replays the shared catalog request at the client cadence through the real
// adapter cache with an injected clock. No live service or credential is used.
import { createCoinGeckoAdapter } from "../lib/market-data/coingecko/adapter.mts";
import { verifiedAssets } from "../lib/market-data/verified-assets.mts";

// Fixture-only credential so the transport reaches the injected fetcher.
process.env.COINGECKO_API_KEY = "offline-budget-fixture";
delete process.env.DEBRO_ENVIRONMENT;

let clock = 1_000_000;
const calls = { coins: 0, rwa: 0, stats: 0 };
const provider = async input => {
  const url = new URL(String(input));
  if (url.pathname.endsWith("/coins/markets")) {
    calls.coins++;
    const ids = url.searchParams.get("ids")?.split(",");
    return Response.json(verifiedAssets.filter(asset => !ids || ids.includes(asset.coinGeckoId)).map(asset => ({
      id: asset.coinGeckoId, name: asset.name, current_price: "300", price_change_percentage_24h: "1",
      last_updated: new Date(clock).toISOString(),
    })));
  }
  if (url.pathname.endsWith("/rwas/markets")) {
    calls.rwa++;
    return Response.json([]);
  }
  calls.stats++;
  return Response.json({ data: url.pathname.split("/").at(-1).split(",").map(mint => {
    const asset = verifiedAssets.find(candidate => candidate.mint === mint);
    return { attributes: { address: mint, decimals: asset.decimals, coingecko_coin_id: asset.coinGeckoId, market_cap_usd: "40" } };
  }) });
};
const adapter = createCoinGeckoAdapter({ fetcher: provider, now: () => clock });
const total = () => calls.coins + calls.rwa + calls.stats;
const rows = [];
const visit = async label => {
  const before = total();
  await adapter.getMarketData();
  rows.push({ at: label, providerCalls: total() - before, ...calls });
};
await visit("0s (cold)");
for (let second = 60; second <= 900; second += 60) {
  clock += 60_000;
  await visit(`${second}s`);
}
console.table(rows.map((row, index) => ({
  Request: index === 0 ? "cold" : `+${index * 60}s`,
  "Provider calls this request": row.providerCalls,
  "Coins markets": row.coins,
  "RWA markets": row.rwa,
  "On-chain stats": row.stats,
})));
if (total() === 0) throw new Error("measurement made no provider calls");
console.log(`15 minutes of 60s foreground refreshes: ${total()} provider calls in total.`);
