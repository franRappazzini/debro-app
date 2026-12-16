import { cgGet } from "./client.mts";
import { verifiedAssets, type VerifiedAsset } from "../verified-assets.mts";
import { marketMetadataMs, marketPriceMs, marketStatisticsMs, mergeMarketAsset, type MarketAsset, type MarketReturns, type Freshness } from "../contract.mts";
import { normalizeSparkline } from "../returns.mts";
const cgImageHosts=new Set(["coin-images.coingecko.com","assets.coingecko.com","assets.geckoterminal.com"]);
function decimal(value:unknown):string|null{if(typeof value!=="string"&&typeof value!=="number")return null;const s=String(value);if(!/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/u.test(s)||!Number.isFinite(Number(s)))return null;return s}
export function money(value:unknown):string|null{const s=decimal(value);return s!==null&&(!s.startsWith("-")||!/[1-9]/u.test(s.split(/[eE]/u)[0]))?s:null}
function percent(value:unknown):string|null{return decimal(value)}
// Multi-period percentages are per-currency fields; a missing or malformed
// period stays null instead of borrowing another period's value.
function returns(row:Record<string,unknown>):MarketReturns{return{
 change7dPercent:percent(row.price_change_percentage_7d_in_currency),
 change30dPercent:percent(row.price_change_percentage_30d_in_currency),
 change1yPercent:percent(row.price_change_percentage_1y_in_currency),
}}
function obj(v:unknown):Record<string,unknown>{return v!==null&&typeof v==="object"&&!Array.isArray(v)?v as Record<string,unknown>: {}}
function image(value:unknown):string|null{try{const u=new URL(String(value));return u.protocol==="https:"&&cgImageHosts.has(u.hostname)?u.toString():null}catch{return null}}
type Dataset={data:unknown;at:number};
export function createCoinGeckoAdapter({fetcher=fetch,now=Date.now,assets=verifiedAssets}:{fetcher?:typeof fetch;now?:()=>number;assets?:readonly VerifiedAsset[]}={}){
 let active=0; const queue: (()=>void)[]=[];
 async function limitedGet(path:string) {
  if(active>=3) await new Promise<void>(resolve=>queue.push(resolve));
  else active++;
  try { return await cgGet(path,fetcher,now); } finally { const next=queue.shift(); if(next) next(); else active--; }
 }
 const latestWithHistory=new Map<string,MarketAsset>();
 const latestCurrent=new Map<string,MarketAsset>();
 const metadata=new Map<string,{name:string;imageUrl:string|null;at:number}>();
 const cache=new Map<string,Dataset>(),pending=new Map<string,Promise<Dataset>>();
 function valid(key:string,data:unknown):boolean {
  if(key.startsWith("coins:")) return Array.isArray(data) && data.every(r=>typeof obj(r).id==="string" && typeof obj(r).name==="string") && new Set(data.map(r=>obj(r).id)).size===data.length;
  if(key.startsWith("stats:")) { const rows=obj(data).data; return Array.isArray(rows)&&rows.every(r=>typeof obj(obj(r).attributes).address==="string") && new Set(rows.map(r=>obj(obj(r).attributes).address)).size===rows.length; }
  if(key.startsWith("rwa:")) return Array.isArray(data) && data.every(r=>typeof obj(r).id==="string" && obj(r).asset_type===key.split(":")[1]) && new Set(data.map(r=>obj(r).id)).size===data.length;
  return false;
 }
 async function dataset(key:string,ttl:number,path:string){
  // Targeted batches have variable keys. Bound the per-instance cache.
  if (cache.size >= 512 && !cache.has(key)) cache.delete(cache.keys().next().value!);
  const fallback=()=>{const x=cache.get(key);return x&&now()-x.at<=900_000?x:{data:null,at:0}};
  const current=cache.get(key);if(current&&now()-current.at<ttl)return current;
  let request=pending.get(key);
  if(!request) {
   request=(async()=>{
    const data=await limitedGet(path);
    if(!valid(key,data)) throw new Error("invalid_response");
    const result={data,at:now()};
    cache.set(key,result);
    return result;
   })().finally(()=>pending.delete(key));
   pending.set(key,request);
  }
  try{return await request}catch{return fallback()}
 }
 async function getMarketData(requestedIds?: readonly string[], {includeHistory=true}: {includeHistory?:boolean}={}) {
  const latest=includeHistory?latestWithHistory:latestCurrent;
  const requested=requestedIds ? assets.filter(asset=>requestedIds.includes(asset.assetId)) : assets;
  const fresh=(at:number|null|undefined,ttl:number)=>at!=null&&now()-at<ttl;
  const selected=requestedIds ? requested.filter(asset=>!fresh(latest.get(asset.assetId)?.priceRetrievedAt,marketPriceMs)) : requested;
  const statsAssets=requestedIds ? requested.filter(asset=>!fresh(latest.get(asset.assetId)?.statisticsRetrievedAt,marketStatisticsMs)) : requested;
  const batches=Array.from({length:Math.ceil(statsAssets.length/20)},(_,i)=>statsAssets.slice(i*20,i*20+20));
  const absent={data:null,at:0};
  const ids=selected.map(asset=>asset.coinGeckoId).join(",");
  // Keep historical responses available to existing API clients. Web requests
  // share the current-only catalog and targeted observations.
  const periods=includeHistory?"24h%2C7d%2C30d%2C1y":"24h";
  const selection=requestedIds?`ids=${ids}`:"category=xstocks-ecosystem&order=market_cap_desc&per_page=250&page=1";
  const catalogPromise=requestedIds&&!ids?Promise.resolve(absent):dataset(
    `coins:${includeHistory?"history":"current"}:${requestedIds?ids:"catalog"}`,marketPriceMs,
    `/coins/markets?vs_currency=usd&${selection}&sparkline=${includeHistory&&!requestedIds}&price_change_percentage=${periods}`);
  const statsPromises=batches.map(async batch=>{
   const addresses=batch.map(a=>a.mint).join(",");
   const stats=await dataset(`stats:${addresses}`,marketStatisticsMs,`/onchain/networks/solana/tokens/multi/${addresses}`);
   return {batch,stats};
  });
  const rwaPromises=(["stock","etf"] as const).map(async type=>{
   if(!requestedIds) return dataset(`rwa:${type}`,marketPriceMs,`/rwas/markets?asset_type=${type}&issuer=xstocks-ecosystem&per_page=250&page=1`);
   const catalog=await catalogPromise;
   const complete=new Set((Array.isArray(catalog.data)?catalog.data:[]).map(obj)
     .filter(row=>money(row.current_price)!==null&&percent(row.price_change_percentage_24h)!==null).map(row=>row.id));
   const ids=selected.filter(asset=>asset.classification===type&&asset.rwaId&&!complete.has(asset.coinGeckoId)).map(asset=>asset.rwaId).join(",");
   return ids ? dataset(`rwa:${type}:${ids}`,marketPriceMs,`/rwas/markets?asset_type=${type}&issuer=xstocks-ecosystem&ids=${ids}`) : absent;
  });
  const [catalog,rwas,results]=await Promise.all([catalogPromise,Promise.all(rwaPromises),Promise.all(statsPromises)]);
  const rows=Array.isArray(catalog.data)?catalog.data:[];
  const byId=new Map(rows.map((r:unknown)=>{const x=obj(r);return [x.id,x]}));
  const rwaMaps=rwas.map(d=>new Map((Array.isArray(d.data)?d.data:[]).map((r:unknown)=>{const x=obj(r);return [x.id,x]})));
  const batchByMint=new Map(results.flatMap(result=>result.batch.map(a=>[a.mint,result.stats] as const)));
  const retrievedAt=now();
  const freshnessOf=(d:Dataset,ttl:number):Freshness=>d.data===null?"unavailable":retrievedAt-d.at<ttl?"fresh":"stale";
  const mapped:MarketAsset[]=requested.map(asset=>{
   const stats=batchByMint.get(asset.mint)??absent;
   const records=Array.isArray(obj(stats.data).data)?obj(stats.data).data as unknown[]:[];
   const s=obj(records.map(r=>obj(obj(r).attributes)).find(r=>r.address===asset.mint));
   const c=obj(byId.get(asset.coinGeckoId));
   const rwaIndex=asset.classification==="stock"?0:asset.classification==="etf"?1:-1;
   const rwaDataset=rwaIndex>=0?rwas[rwaIndex]:null;
   const r=rwaIndex>=0&&asset.rwaId?obj(rwaMaps[rwaIndex].get(asset.rwaId)):{};
   const tokenized=obj(r.tokenized_market_data);
   const primary=money(c.current_price),primaryChange=percent(c.price_change_percentage_24h);
   const fallback=money(tokenized.current_price),fallbackChange=percent(tokenized.price_change_percentage_24h);
   // Prefer a complete primary pair, then a complete verified RWA pair. Never
   // combine a price from one dataset with a percentage from the other.
   const scope=primary!==null&&primaryChange!==null?"individual_xstock":fallback!==null&&fallbackChange!==null?"aggregated_rwa":primary!==null?"individual_xstock":fallback!==null?"aggregated_rwa":null;
   const price=scope==="individual_xstock"?primary:scope==="aggregated_rwa"?fallback:null;
   const change=scope==="individual_xstock"?(primaryChange??null):scope==="aggregated_rwa"?(fallbackChange??null):null;
   const priceData=scope==="individual_xstock"?catalog:scope==="aggregated_rwa"?rwaDataset:null;
   // Multi-period returns and the sparkline come from the individual xStock row
   // only; the aggregated RWA reference has no equivalent series and must not be
   // combined with the headline price as if they were one observation.
   const individual=includeHistory&&scope==="individual_xstock"&&primary!==null?c:null;
   const periodReturns=individual?returns(individual):null;
   // Omitted (sparkline not requested or absent) stays undefined so a shared
   // cache can keep an existing compatible series; a present but empty or
   // malformed series is explicitly unavailable, and an aggregated RWA price is
   // incompatible with an individual-token series.
   const sparklineField=individual?individual.sparkline_in_7d:undefined;
   const sparkline=!individual?null:sparklineField===undefined?undefined:normalizeSparkline(obj(sparklineField).price);
   const sparklineAt=sparkline===undefined||!individual?null:catalog.at||null;
   const timestamp=scope==="individual_xstock"?c.last_updated:scope==="aggregated_rwa"?tokenized.last_updated:null;
   const validTimestamp=typeof timestamp==="string"&&!Number.isNaN(Date.parse(timestamp))?timestamp:null;
   const idMatch=s.address===asset.mint&&(s.coingecko_coin_id==null||s.coingecko_coin_id===asset.coinGeckoId)&&s.decimals===asset.decimals;
   const volume=idMatch?money(obj(s.volume_usd).h24):null,cap=idMatch?money(s.market_cap_usd):null,reserve=idMatch?money(s.total_reserve_in_usd):null,fdv=idMatch?money(s.fdv_usd):null;
   const onchainPrice=idMatch?money(s.price_usd):null,normalizedSupply=idMatch?money(s.normalized_total_supply):null;
   const rawSupply=idMatch&&typeof s.total_supply==="string"&&/^(?:0|[1-9]\d{0,19})(?:\.0+)?$/u.test(s.total_supply)?s.total_supply:null;
   const onchainValuation=onchainPrice!==null&&normalizedSupply!==null&&fdv!==null&&rawSupply!==null
     ?{priceUsd:onchainPrice,rawSupply,normalizedSupply,fdvUsd:fdv}:null;
   let meta=metadata.get(asset.assetId);
   if(!fresh(meta?.at,marketMetadataMs)&&typeof c.name==="string") {
    meta={name:c.name,imageUrl:image(c.image),at:catalog.at};metadata.set(asset.assetId,meta);
   }
   const name=meta?.name??asset.name,imageUrl=meta?.imageUrl??null,hasStats=Boolean(s.address&&idMatch);
   const availability=price!==null&&change!==null&&volume!==null&&cap!==null&&reserve!==null&&fdv!==null&&hasStats&&typeof c.name==="string"&&imageUrl!==null?"available":price!==null||hasStats?"partial":"unavailable";
   const metadataFreshness:Freshness=meta?fresh(meta.at,marketMetadataMs)?"fresh":"stale":"unavailable",priceFreshness=priceData?freshnessOf(priceData,60_000):"unavailable",statisticsFreshness=freshnessOf(stats,300_000);
   const stale=[metadataFreshness,priceFreshness,statisticsFreshness].includes("stale");
   const observed:MarketAsset={assetId:asset.assetId,symbol:asset.symbol,name,classification:asset.classification,network:"solana-mainnet",mint:asset.mint,imageUrl,indicativePriceUsd:price,change24hPercent:change,returns:periodReturns,sparkline7d:sparkline,sparklineRetrievedAt:sparklineAt,volume24hUsd:volume,marketCapUsd:cap,liquidityUsd:reserve,fullyDilutedValuationUsd:fdv,onchainValuation,retrievedAt:Math.min(catalog.at||retrievedAt,priceData?.at||retrievedAt,stats.at||retrievedAt),metadataRetrievedAt:meta?.at??null,priceRetrievedAt:priceData?.at||null,statisticsRetrievedAt:idMatch?stats.at||null:null,providerTimestamp:validTimestamp,providerTimestampSource:validTimestamp?(scope==="individual_xstock"?"coin_last_updated":"rwa_tokenized_last_updated"):null,priceScope:scope,metadataFreshness,priceFreshness,statisticsFreshness,availability,freshness:availability==="unavailable"?"unavailable":stale?"stale":"fresh",priceUnitCompatibility:"unverified",eligibleForValuation:false};
   const merged=mergeMarketAsset(latest.get(asset.assetId),observed);
   const priceFreshnessNow=merged.priceRetrievedAt===null?"unavailable":fresh(merged.priceRetrievedAt,marketPriceMs)?"fresh":"stale";
   const statsFreshnessNow=merged.statisticsRetrievedAt===null?"unavailable":fresh(merged.statisticsRetrievedAt,marketStatisticsMs)?"fresh":"stale";
   const hasPrice=merged.priceRetrievedAt!==null&&retrievedAt-merged.priceRetrievedAt<=900_000;
   const hasStatistics=merged.statisticsRetrievedAt!==null&&retrievedAt-merged.statisticsRetrievedAt<=900_000;
   const value:MarketAsset={...merged,priceFreshness:hasPrice?priceFreshnessNow:"unavailable",
     statisticsFreshness:hasStatistics?statsFreshnessNow:"unavailable",
     indicativePriceUsd:hasPrice?merged.indicativePriceUsd:null,change24hPercent:hasPrice?merged.change24hPercent:null,
     returns:hasPrice?merged.returns??null:null,sparkline7d:hasPrice?merged.sparkline7d:null,
     sparklineRetrievedAt:hasPrice?merged.sparklineRetrievedAt??null:null,
     priceScope:hasPrice?merged.priceScope:null,providerTimestamp:hasPrice?merged.providerTimestamp:null,
     providerTimestampSource:hasPrice?merged.providerTimestampSource:null,
     volume24hUsd:hasStatistics?merged.volume24hUsd:null,marketCapUsd:hasStatistics?merged.marketCapUsd:null,
     liquidityUsd:hasStatistics?merged.liquidityUsd:null,fullyDilutedValuationUsd:hasStatistics?merged.fullyDilutedValuationUsd:null,onchainValuation:hasStatistics?merged.onchainValuation:null,
     availability:hasPrice||hasStatistics?merged.availability==="available"?"available":"partial":"unavailable",
     freshness:!hasPrice&&!hasStatistics?"unavailable":[metadataFreshness,priceFreshnessNow,statsFreshnessNow].includes("stale")?"stale":"fresh"};
   latest.set(asset.assetId,merged);
   if(!includeHistory) {
    delete value.returns;
    delete value.sparkline7d;
    delete value.sparklineRetrievedAt;
   }
   return value;
  });
  return {assets:mapped,retrievedAt};
 };
 return { getMarketData };
}
