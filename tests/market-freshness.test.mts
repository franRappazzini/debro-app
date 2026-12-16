import {test} from "node:test";
import assert from "node:assert/strict";
import {marketAtElapsed} from "../app/broker/market-freshness.mts";
import { mergeMarketAsset, type MarketAsset, type MarketDataResult } from "../lib/market-data/contract.mts";
const a:MarketAsset={assetId:"abbvx",symbol:"ABBVx",name:"AbbVie xStock",classification:"stock",network:"solana-mainnet",mint:"mint",imageUrl:null,indicativePriceUsd:"284.58",change24hPercent:"-2.64718",volume24hUsd:"100",marketCapUsd:"200",liquidityUsd:"300",fullyDilutedValuationUsd:"400",retrievedAt:1000,metadataRetrievedAt:1000,priceRetrievedAt:1000,statisticsRetrievedAt:1000,providerTimestamp:null,providerTimestampSource:null,priceScope:"aggregated_rwa",availability:"partial",freshness:"fresh",metadataFreshness:"fresh",priceFreshness:"fresh",statisticsFreshness:"fresh",priceUnitCompatibility:"unverified",eligibleForValuation:false};
const data:MarketDataResult={assets:[a],retrievedAt:1000};
test("client advances retained dataset ages after failed refresh and removes expired values",()=>{
 assert.equal(marketAtElapsed(data,59_999).assets[0].priceFreshness,"fresh");
 const stale=marketAtElapsed(data,60_000).assets[0];assert.equal(stale.priceFreshness,"stale");assert.equal(stale.freshness,"stale");assert.equal(stale.indicativePriceUsd,"284.58");
 assert.equal(marketAtElapsed(data,300_000).assets[0].statisticsFreshness,"stale");
 const expired=marketAtElapsed(data,900_001).assets[0];assert.equal(expired.indicativePriceUsd,null);assert.equal(expired.change24hPercent,null);assert.equal(expired.marketCapUsd,null);assert.equal(expired.priceScope,null);assert.equal(expired.freshness,"unavailable");
});
test("server dataset age is included without comparing client and server wall clocks",()=>{
 const alreadyOld={...data,retrievedAt:101_000};assert.equal(marketAtElapsed(alreadyOld,1).assets[0].priceFreshness,"stale");assert.equal(marketAtElapsed(alreadyOld,800_001).assets[0].priceFreshness,"unavailable");
});

test("late catalog cannot roll a comparable Jupiter price back or revive an expired price", () => {
  const targeted = { ...a, provider: "jupiter", priceBlockId: 300, indicativePriceUsd: "15",
    priceRetrievedAt: 2_000, retrievedAt: 2_000 } satisfies MarketAsset;
  const catalog = { ...targeted, priceBlockId: 299, indicativePriceUsd: "12",
    marketCapUsd: "400", priceRetrievedAt: 3_000, statisticsRetrievedAt: 3_000 };
  const merged = mergeMarketAsset(targeted, catalog, 3_000);
  assert.equal(merged.indicativePriceUsd, "15");
  assert.equal(merged.priceBlockId, 300);
  assert.equal(merged.priceRetrievedAt, 2_000);
  assert.equal(merged.statisticsRetrievedAt, 3_000);
  assert.equal(merged.marketCapUsd, "400");
  assert.equal(mergeMarketAsset(targeted, { ...catalog, indicativePriceUsd: null, priceBlockId: null }, 3_000).indicativePriceUsd, null);
  assert.equal(mergeMarketAsset(targeted, catalog, 902_001).indicativePriceUsd, "12");
  assert.equal(mergeMarketAsset(targeted, a, 3_000).provider, undefined);
});
