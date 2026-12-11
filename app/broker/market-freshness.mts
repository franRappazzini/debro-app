import { marketMetadataMs, marketPriceMs, marketRetentionMs, marketStatisticsMs, type Freshness, type MarketAsset, type MarketDataResult } from "../../lib/market-data/contract.mts";
import { verifiedAssets } from "../../lib/market-data/verified-assets.mts";
const names=new Map(verifiedAssets.map(asset=>[asset.assetId,asset.name]));
const ageState=(at:number|null,serverNow:number,elapsed:number,ttl:number,retention=900_000):Freshness=>{
 if(at===null||!Number.isFinite(at))return "unavailable";
 const age=Math.max(0,serverNow-at+Math.max(0,elapsed));
 return age>retention?"unavailable":age<ttl?"fresh":"stale";
};
/** Advance dataset age after delivery without assuming client and server clocks match. */
export function marketAtElapsed(data:MarketDataResult,elapsed:number,retentionMs=marketRetentionMs):MarketDataResult {
 return {...data,assets:data.assets.map((asset):MarketAsset=>{
  const metadataFreshness=ageState(asset.metadataRetrievedAt,data.retrievedAt,elapsed,marketMetadataMs,Infinity);
  const priceFreshness=ageState(asset.priceRetrievedAt,data.retrievedAt,elapsed,marketPriceMs,retentionMs);
  const statisticsFreshness=ageState(asset.statisticsRetrievedAt,data.retrievedAt,elapsed,marketStatisticsMs,retentionMs);
  // The series has its own retrieval time: it can outlive a price refresh that
  // could not provide it, and expires on its own retention window.
  const seriesFreshness=ageState(asset.sparklineRetrievedAt??null,data.retrievedAt,elapsed,marketPriceMs,retentionMs);
  const price=priceFreshness==="unavailable"?null:asset.indicativePriceUsd;
  const volume=statisticsFreshness==="unavailable"?null:asset.volume24hUsd;
  const cap=statisticsFreshness==="unavailable"?null:asset.marketCapUsd;
  const liquidity=statisticsFreshness==="unavailable"?null:asset.liquidityUsd;
  const fdv=statisticsFreshness==="unavailable"?null:asset.fullyDilutedValuationUsd;
  const availability=price===null&&volume===null&&cap===null&&liquidity===null&&fdv===null?"unavailable":asset.availability==="available"&&price!==null&&statisticsFreshness!=="unavailable"?"available":"partial";
  const stale=[metadataFreshness,priceFreshness,statisticsFreshness].includes("stale");
  return {...asset,name:metadataFreshness==="unavailable"?names.get(asset.assetId)??asset.name:asset.name,imageUrl:metadataFreshness==="unavailable"?null:asset.imageUrl,indicativePriceUsd:price,change24hPercent:priceFreshness==="unavailable"?null:asset.change24hPercent,returns:priceFreshness==="unavailable"?null:asset.returns??null,sparkline7d:seriesFreshness==="unavailable"?null:asset.sparkline7d,sparklineRetrievedAt:seriesFreshness==="unavailable"?null:asset.sparklineRetrievedAt??null,priceScope:priceFreshness==="unavailable"?null:asset.priceScope,providerTimestamp:priceFreshness==="unavailable"?null:asset.providerTimestamp,providerTimestampSource:priceFreshness==="unavailable"?null:asset.providerTimestampSource,volume24hUsd:volume,marketCapUsd:cap,liquidityUsd:liquidity,fullyDilutedValuationUsd:fdv,onchainValuation:statisticsFreshness==="unavailable"?null:asset.onchainValuation,metadataFreshness,priceFreshness,statisticsFreshness,availability,freshness:availability==="unavailable"?"unavailable":stale?"stale":"fresh"};
 })};
}
