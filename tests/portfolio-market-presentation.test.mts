import assert from "node:assert/strict";
import test from "node:test";
import { QueryClient } from "@tanstack/react-query";
import { selectedPortfolioOptions } from "../lib/data/portfolio.mts";
import type { MarketAsset } from "../lib/market-data/contract.mts";
import type { Portfolio, Position } from "../lib/portfolio/holdings.mts";

// Mirror of the shared presentation mapping in app/broker/portfolio-query.tsx:
// one exact-identity market observation supplies valuation, logo and change.
import { compatibleMarketAsset, compatibleMarketValuation, positionMarketChange } from "../lib/portfolio/view.mts";

const logo = "https://coin-images.coingecko.com/coins/images/1/large/aaplx.png";
const mint = "XDmChzKHMWhtW6vSf4NEAFV7wiVptdMJu3BEBQZV5wc";
const asset = { id: "aaplx", issuerId: "aaplx", ticker: "AAPLx", name: "Apple xStock", underlying: "AAPL", exchange: "NASDAQ", type: "stock",
  logo: null, priceUsd: null, change: null, tokenIsin: "", underlyingIsin: null, description: "", mint, decimals: 8,
  tokenProgram: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb", verification: "verified", halted: false } as const;
const position: Position = { asset, rawAmount: "200000000", decimals: 8, baseAmount: "2", uiAmount: "2", multiplier: 1, scaled: false, accounts: 1 };
const market = { assetId: "aaplx", symbol: "AAPLx", name: "Apple xStock", classification: "stock", network: "solana-mainnet", mint,
  imageUrl: logo, indicativePriceUsd: "10", change24hPercent: "1.5", priceScope: "individual_xstock", priceFreshness: "fresh",
  metadataFreshness: "fresh", statisticsFreshness: "fresh", metadataRetrievedAt: 1_000 } as MarketAsset;

function present(positions: readonly Position[], assets: readonly MarketAsset[]) {
  return positions.map(item => {
    const matched = compatibleMarketAsset(item, assets.find(candidate => candidate.assetId === item.asset.id));
    const compatible = compatibleMarketValuation(item, matched);
    return { asset: { ...item.asset, logo: matched?.imageUrl ?? item.asset.logo ?? null, priceUsd: compatible?.price ?? item.indicativePriceUsd ?? null },
      change: positionMarketChange(item, matched, compatible) };
  });
}

test("the shared portfolio presentation reuses one market observation for logo, price and 24h change", () => {
  const [row] = present([position], [market]);
  assert.equal(row.asset.logo, logo);
  assert.equal(row.asset.priceUsd, 10);
  assert.deepEqual(row.change, { value: "1.5", reference: false, aggregate: false, stale: false });
});

test("a legitimate holding logo survives when no compatible market image exists", () => {
  const existing = { ...asset, logo: "https://issuer.example/aaplx.png" };
  assert.equal(present([{ ...position, asset: existing }], [{ ...market, mint: "other" }])[0].asset.logo, existing.logo);
  assert.equal(present([{ ...position, asset: existing }], [{ ...market, imageUrl: null }])[0].asset.logo, existing.logo);
  assert.equal(present([{ ...position, asset: { ...existing, logo: null } }], [{ ...market, imageUrl: null }])[0].asset.logo, null);
  // A compatible market image is the shared verified metadata; a mismatched
  // observation never contributes its image or change.
  assert.equal(present([{ ...position, asset: existing }], [market])[0].asset.logo, logo);
  const mismatched = present([position], [{ ...market, assetId: "tslax" }]);
  assert.equal(mismatched[0].asset.logo, null);
  assert.equal(mismatched[0].change, null);
});

test("presentation enrichment never adds provider work: it reads the existing market cache only", async () => {
  const client = new QueryClient();
  let requests = 0;
  const oldFetch = globalThis.fetch;
  globalThis.fetch = async () => { requests++; return Response.json({ walletCount: 1, positions: [], status: "fresh", cluster: "mainnet", fetchedAt: 1 }); };
  try {
    await client.fetchQuery({ ...selectedPortfolioOptions("wallet"), queryFn: async () => {
      requests++;
      return { cluster: "mainnet", walletCount: 1, positions: [position], status: "fresh", fetchedAt: 1 } as Portfolio;
    } });
    present([position], []);
    assert.equal(requests, 1);
  } finally { globalThis.fetch = oldFetch; client.clear(); }
});
