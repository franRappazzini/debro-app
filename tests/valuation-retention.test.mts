import assert from "node:assert/strict";
import test from "node:test";
import { marketAtElapsed } from "../app/broker/market-freshness.mts";
import { investedView } from "../app/broker/home/home-view.mts";
import { compatibleMarketValuation } from "../lib/portfolio/view.mts";
import { marketValuationRetentionMs, type MarketAsset, type MarketDataResult } from "../lib/market-data/contract.mts";
import type { Position } from "../lib/portfolio/holdings.mts";

const observedAt = 1_000;
const asset: MarketAsset = {
  assetId: "aaplx", symbol: "AAPLx", name: "Apple xStock", classification: "stock", network: "solana-mainnet", mint: "mint",
  imageUrl: null, indicativePriceUsd: "10", change24hPercent: "1.5", volume24hUsd: "100", marketCapUsd: "200",
  liquidityUsd: "300", fullyDilutedValuationUsd: "400", retrievedAt: observedAt, providerTimestamp: null,
  providerTimestampSource: null, priceScope: "individual_xstock", metadataRetrievedAt: observedAt,
  priceRetrievedAt: observedAt, statisticsRetrievedAt: observedAt, availability: "available", freshness: "fresh",
  metadataFreshness: "fresh", priceFreshness: "fresh", statisticsFreshness: "fresh",
  priceUnitCompatibility: "unverified", eligibleForValuation: false,
};
const data: MarketDataResult = { assets: [asset], retrievedAt: observedAt };
const position: Position = {
  asset: { id: "aaplx", mint: "mint", verification: "verified" } as Position["asset"],
  rawAmount: "200000000", decimals: 8, baseAmount: "2", uiAmount: "2", multiplier: 1, scaled: false, accounts: 1,
};

test("normal market display expires at 15 minutes while valuation display keeps honest last-known evidence", () => {
  const elapsed = 16 * 60_000;
  assert.equal(marketAtElapsed(data, elapsed).assets[0].indicativePriceUsd, null);
  const retained = marketAtElapsed(data, elapsed, marketValuationRetentionMs).assets[0];
  assert.equal(retained.indicativePriceUsd, "10");
  assert.equal(retained.priceFreshness, "stale");
  assert.notEqual(retained.freshness, "fresh");
  assert.deepEqual(compatibleMarketValuation(position, retained), { price: 10, value: 20, stale: true });
  // Past the display retention there is no valid prior evidence.
  assert.equal(marketAtElapsed(data, marketValuationRetentionMs + 1, marketValuationRetentionMs).assets[0].indicativePriceUsd, null);
});

test("last-known valuation still requires the exact identity, unit and multiplier basis", () => {
  const stale = marketAtElapsed(data, 20 * 60_000, marketValuationRetentionMs).assets[0];
  // A verified new quantity is valued with the last-known unit price.
  assert.deepEqual(compatibleMarketValuation({ ...position, rawAmount: "300000000", baseAmount: "3", uiAmount: "3" }, stale),
    { price: 10, value: 30, stale: true });
  assert.equal(compatibleMarketValuation({ ...position, multiplier: 2 }, stale), null);
  assert.equal(compatibleMarketValuation({ ...position, uiAmount: "4" }, stale), null);
  assert.equal(compatibleMarketValuation(position, { ...stale, mint: "other" }), null);
  assert.equal(compatibleMarketValuation(position, { ...stale, network: "solana-devnet" as never }), null);
  assert.equal(compatibleMarketValuation(position, { ...stale, indicativePriceUsd: null }), null);
});

test("an aged compatible valuation keeps the invested total and allocation, labelled last known", () => {
  const rows = [{ asset: { type: "stock" as const }, value: 20 }];
  const view = investedView("holdings", 20, rows, 1_000, { at: observedAt });
  assert.equal(view.kind, "value");
  assert.equal(view.kind === "value" ? view.total : null, 20);
  assert.deepEqual(view.kind === "value" ? view.allocation : null, [{ category: "stock", percentage: 100 }]);
  assert.deepEqual(view.kind === "value" ? view.lastKnown : null, { at: observedAt });
  // A stale portfolio still shows the last total with its stale label.
  const stale = investedView("stale", 20, rows, 1_000, { at: observedAt });
  assert.equal(stale.kind, "stale");
  assert.equal(stale.kind === "stale" ? stale.total : null, 20);
  assert.deepEqual(stale.kind === "stale" ? stale.lastKnown : null, { at: observedAt });
});
