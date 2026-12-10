import {test} from "node:test";
import assert from "node:assert/strict";
import {marketAtElapsed} from "../app/broker/market-freshness.mts";
import type {MarketAsset,MarketDataResult} from "../lib/market-data/contract.mts";
const a:MarketAsset={assetId:"abbvx",symbol:"ABBVx",name:"AbbVie xStock",classification:"stock",network:"solana-mainnet",mint:"mint",imageUrl:null,indicativePriceUsd:"284.58",change24hPercent:"-2.64718",returns:{change7dPercent:"1.5",change30dPercent:"0",change1yPercent:null},sparkline7d:[1,2,3],sparklineRetrievedAt:1000,volume24hUsd:"100",marketCapUsd:"200",liquidityUsd:"300",fullyDilutedValuationUsd:"400",retrievedAt:1000,metadataRetrievedAt:1000,priceRetrievedAt:1000,statisticsRetrievedAt:1000,providerTimestamp:null,providerTimestampSource:null,priceScope:"aggregated_rwa",availability:"partial",freshness:"fresh",metadataFreshness:"fresh",priceFreshness:"fresh",statisticsFreshness:"fresh",priceUnitCompatibility:"unverified",eligibleForValuation:false};
const data:MarketDataResult={assets:[a],retrievedAt:1000};
test("client advances retained dataset ages after failed refresh and removes expired values",()=>{
 assert.equal(marketAtElapsed(data,59_999).assets[0].priceFreshness,"fresh");
 const stale=marketAtElapsed(data,60_000).assets[0];assert.equal(stale.priceFreshness,"stale");assert.equal(stale.freshness,"stale");assert.equal(stale.indicativePriceUsd,"284.58");
 // Stale price evidence keeps its returns and series; expiry clears them together.
 assert.deepEqual(stale.returns,{change7dPercent:"1.5",change30dPercent:"0",change1yPercent:null});assert.deepEqual(stale.sparkline7d,[1,2,3]);
 assert.equal(marketAtElapsed(data,300_000).assets[0].statisticsFreshness,"stale");
 const expired=marketAtElapsed(data,900_001).assets[0];assert.equal(expired.indicativePriceUsd,null);assert.equal(expired.change24hPercent,null);assert.equal(expired.returns,null);assert.equal(expired.sparkline7d,null);assert.equal(expired.marketCapUsd,null);assert.equal(expired.priceScope,null);assert.equal(expired.freshness,"unavailable");
});
test("server dataset age is included without comparing client and server wall clocks",()=>{
 const alreadyOld={...data,retrievedAt:101_000};assert.equal(marketAtElapsed(alreadyOld,1).assets[0].priceFreshness,"stale");assert.equal(marketAtElapsed(alreadyOld,800_001).assets[0].priceFreshness,"unavailable");
});
test("the sparkline expires on its own retrieval time, independently of a fresh price",()=>{
 // The price was refreshed recently but the preserved series is almost at the
 // 15-minute retention boundary.
 const refreshed={assets:[{...a,priceRetrievedAt:900_000,sparklineRetrievedAt:1000}],retrievedAt:900_000};
 const kept=marketAtElapsed(refreshed,0).assets[0];
 assert.equal(kept.priceFreshness,"fresh");assert.deepEqual(kept.sparkline7d,[1,2,3]);
 const expired=marketAtElapsed(refreshed,2_000).assets[0];
 assert.equal(expired.priceFreshness,"fresh");assert.equal(expired.sparkline7d,null);assert.equal(expired.sparklineRetrievedAt,null);
});
