// Replay the documented UI refresh events through the real CoinGecko transports.
// Pass the extracted baseline checkout as the first argument. No live services are contacted.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const baseline = process.argv[2];
assert.ok(baseline, "Pass a directory containing the baseline lib and node_modules");
process.env.COINGECKO_API_KEY = "offline-count-fixture";
delete process.env.DEBRO_ENVIRONMENT;

async function measure(root, current) {
  const load = file => import(pathToFileURL(resolve(root, file)).href);
  const { createCoinGeckoAdapter } = await load("lib/market-data/coingecko/adapter.mts");
  const { verifiedAssets } = await load("lib/market-data/verified-assets.mts");
  const walletPolicy = await load("lib/data/portfolio.mts");
  const { cgGet } = await load("lib/market-data/coingecko/client.mts");
  const { createCoinGeckoWalletReader } = await load("lib/portfolio/coingecko-wallet.mts");
  const wallet = "11111111111111111111111111111111";
  let clock = 1_000_000;
  const requests = { market: 0, wallet: 0 };
  const counts = [];
  let indexedAt = Date.now() - 60_000;
  const provider = async input => {
    const url = new URL(input);
    if (url.pathname.includes("/wallets/")) {
      requests.wallet++;
      return Response.json({ data: { attributes: { wallet_address: wallet, total_holdings: 0, balances: [],
        networks: [{ network: "solana", last_updated_at: new Date(indexedAt).toISOString() }] } } });
    }
    requests.market++;
    if (url.pathname.endsWith("/coins/markets")) {
      const ids = url.searchParams.get("ids")?.split(",");
      return Response.json(verifiedAssets.filter(asset => !ids || ids.includes(asset.coinGeckoId)).map(asset => ({
        id: asset.coinGeckoId, name: asset.name, current_price: "300", price_change_percentage_24h: "1",
      })));
    }
    if (url.pathname.endsWith("/rwas/markets")) return Response.json([]);
    return Response.json({ data: url.pathname.split("/").at(-1).split(",").map(mint => {
      const asset = verifiedAssets.find(asset => asset.mint === mint);
      return { attributes: { address: mint, decimals: asset.decimals, coingecko_coin_id: asset.coinGeckoId, market_cap_usd: "40" } };
    }) });
  };
  const market = createCoinGeckoAdapter({ fetcher: provider, now: () => clock });
  const walletRead = createCoinGeckoWalletReader({}, [], path => cgGet(path, provider));
  const readWallet = () => walletRead(wallet);
  const phase = async (scenario, run) => {
    const before = { ...requests };
    await run();
    counts.push({ scenario, market: requests.market - before.market, wallet: requests.wallet - before.wallet });
  };
  await phase("Cold Home", async () => { await Promise.all([market.getMarketData(), readWallet()]); });
  await phase("Warm Discover, Portfolio, then AAPLx", async () => {
    clock += 10_000;
    // Route observers in both versions reuse their warm client cache.
  });
  await phase("Two AAPLx revisits after price expiry", async () => {
    for (let i = 0; i < 2; i++) {
      clock += 61_000;
      if (current) await market.getMarketData(["aaplx"]);
      else await Promise.all([market.getMarketData(), readWallet()]);
    }
  });
  await phase("Focus after another 60s while hidden on Asset Detail", async () => {
    clock += 61_000;
    if (!current) await Promise.all([market.getMarketData(), readWallet()]);
  });
  await phase("Settlement, index one read behind", async () => {
    const finalized = Date.now() - 1000;
    if (!current) {
      // Let each pre-submit, post-submit and final invalidation finish.
      await readWallet();
      await readWallet();
      indexedAt = finalized;
      await readWallet();
    } else {
      await walletPolicy.catchUpPortfolio(readWallet, finalized, new AbortController().signal, async () => { indexedAt = finalized; });
    }
  });
  return counts;
}

const before = await measure(baseline, false);
const after = await measure(new URL("..", import.meta.url).pathname, true);
console.table(before.map((entry, index) => ({ Scenario: entry.scenario, "Market before": entry.market, "Market after": after[index].market,
  "Wallet before": entry.wallet, "Wallet after": after[index].wallet })));
