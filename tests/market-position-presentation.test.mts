import assert from "node:assert/strict";
import test from "node:test";
import { compatibleMarketAsset, compatibleMarketValuation, positionMarketChange, type MarketChange } from "../lib/portfolio/view.mts";
import type { Position } from "../lib/portfolio/holdings.mts";
import type { MarketAsset } from "../lib/market-data/contract.mts";

const mint = "XDmChzKHMWhtW6vSf4NEAFV7wiVptdMJu3BEBQZV5wc";
function position(overrides: Partial<Position> = {}): Position {
  return { asset: { id: "aaplx", mint, verification: "verified", ticker: "AAPLx", name: "Apple xStock", type: "stock" },
    rawAmount: "200", baseAmount: "2", uiAmount: "2", multiplier: 1, scaled: false, accounts: 1, ...overrides } as Position;
}
function market(overrides: Partial<MarketAsset> = {}): MarketAsset {
  return { assetId: "aaplx", symbol: "AAPLx", name: "Apple xStock", classification: "stock", network: "solana-mainnet",
    mint, imageUrl: "https://coin-images.coingecko.com/coins/images/1/large/aaplx.png", indicativePriceUsd: "10",
    change24hPercent: "1.5", priceScope: "individual_xstock", priceFreshness: "fresh", statisticsFreshness: "fresh",
    metadataFreshness: "fresh", ...overrides } as MarketAsset;
}

test("market metadata is reused only for the exact verified asset, mint and network", () => {
  assert.equal(compatibleMarketAsset(position(), market())?.assetId, "aaplx");
  for (const changed of [{ assetId: "tslax" }, { mint: "other" }, { network: "solana-devnet" }])
    assert.equal(compatibleMarketAsset(position(), market(changed as never)), undefined);
  assert.equal(compatibleMarketAsset(position({ asset: { ...position().asset, verification: "unavailable" } }), market()), undefined);
  assert.equal(compatibleMarketAsset(position({ asset: { ...position().asset, mint: null } }), market()), undefined);
  assert.equal(compatibleMarketAsset(position(), undefined), undefined);
});

test("24h change is a separate market reference unless the displayed price uses the same exact observation", () => {
  const valued = compatibleMarketValuation(position(), market());
  assert.deepEqual(valued, { price: 10, value: 20, stale: false, observedAt: null, basis: "market_price" });
  assert.deepEqual(positionMarketChange(position(), market(), valued), { value: "1.5", reference: false, aggregate: false, stale: false });

  // Scaled/multiplied quantities use the on-chain quote: the same market
  // change is still a reference, never personal P&L.
  const scaled = position({ multiplier: 2, uiAmount: "4", decimals: 8, rawAmount: "200000000" });
  const quote = market({ statisticsFreshness: "fresh", onchainValuation: { rawSupply: "1000000000.0", normalizedSupply: "10", priceUsd: "10", fdvUsd: "100" } });
  const quoted = compatibleMarketValuation(scaled, quote);
  assert.deepEqual(quoted, { price: 5, value: 20, stale: false, observedAt: null, basis: "onchain" });
  assert.equal(positionMarketChange(scaled, quote, quoted)?.reference, true);

  // An aged but compatible observation keeps the last-known valuation and is
  // never presented as a fresh basis for the 24h change.
  const aged = compatibleMarketValuation(position(), market({ priceFreshness: "stale" }));
  assert.deepEqual(aged, { price: 10, value: 20, stale: true, observedAt: null, basis: "market_price" });
  assert.deepEqual(positionMarketChange(position(), market({ priceFreshness: "stale" }), aged),
    { value: "1.5", reference: true, aggregate: false, stale: true });
  assert.equal(compatibleMarketValuation(position(), market({ priceFreshness: "unavailable" })), null);
  assert.equal(positionMarketChange(position(), market(), null)?.reference, true);
  // A fresh on-chain basis is still a separate reference from the 24h price change.
  const onchainPosition = { ...position(), decimals: 2 };
  const onchain = market({ statisticsRetrievedAt: 10, priceRetrievedAt: 5,
    onchainValuation: { rawSupply: "1000000000.0", normalizedSupply: "10000000", priceUsd: "10", fdvUsd: "100000000" } });
  const onchainValuation = compatibleMarketValuation(onchainPosition, onchain);
  assert.equal(onchainValuation?.basis, "onchain");
  assert.equal(positionMarketChange(onchainPosition, onchain, onchainValuation)?.reference, true);
});

test("24h change keeps aggregate scope, neutral zero and missing values without fabricating a zero", () => {
  const aggregate = market({ priceScope: "aggregated_rwa", change24hPercent: "-2.5" });
  const change = positionMarketChange(position(), aggregate, compatibleMarketValuation(position(), aggregate)) as MarketChange;
  assert.equal(change.aggregate, true);
  assert.equal(change.reference, true);
  assert.equal(positionMarketChange(position(), market({ change24hPercent: "0" }), compatibleMarketValuation(position(), market({ change24hPercent: "0" })))?.value, "0");
  for (const missing of [null, undefined, "abc", "NaN", "Infinity", ""])
    assert.equal(positionMarketChange(position(), market({ change24hPercent: missing as never }), null), null);
  // A mismatched observation contributes neither a logo nor a change.
  assert.equal(positionMarketChange(position(), market({ mint: "other" }), null), null);
});
