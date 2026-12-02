import { cgGet, RateLimited } from "./client.mts";
import { verifiedAssets, type VerifiedAsset } from "../verified-assets.mts";
import type { MarketAsset, MarketDataProvider, Freshness } from "../contract.mts";
const cgImageHosts=new Set(["coin-images.coingecko.com","assets.coingecko.com","assets.geckoterminal.com"]);
function decimal(value:unknown):string|null{if(typeof value!=="string"&&typeof value!=="number")return null;const s=String(value);if(!/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/u.test(s)||!Number.isFinite(Number(s)))return null;return s}
export function money(value:unknown):string|null{const s=decimal(value);return s!==null&&(!s.startsWith("-")||!/[1-9]/u.test(s.split(/[eE]/u)[0]))?s:null}
function percent(value:unknown):string|null{return decimal(value)}
function obj(v:unknown):Record<string,unknown>{return v!==null&&typeof v==="object"&&!Array.isArray(v)?v as Record<string,unknown>: {}}
function image(value:unknown):string|null{try{const u=new URL(String(value));return u.protocol==="https:"&&cgImageHosts.has(u.hostname)?u.toString():null}catch{return null}}
type Dataset={data:unknown;at:number};
export function createCoinGeckoAdapter({fetcher=fetch,now=Date.now,assets=verifiedAssets}:{fetcher?:typeof fetch;now?:()=>number;assets?:readonly VerifiedAsset[]}={}){
 let active=0; const queue: (()=>void)[]=[];
 async function limitedGet(path:string) {
  if(active>=3) await new Promise<void>(resolve=>queue.push(resolve));
  else active++;
  try { return await cgGet(path,fetcher); } finally { const next=queue.shift(); if(next) next(); else active--; }
 }
 const cache=new Map<string,Dataset>(),pending=new Map<string,Promise<Dataset>>(), cooldown=new Map<string,number>();
 function valid(key:string,data:unknown):boolean {
  if(key==="catalog") return Array.isArray(data) && data.every(r=>typeof obj(r).id==="string" && typeof obj(r).name==="string") && new Set(data.map(r=>obj(r).id)).size===data.length;
  if(key.startsWith("stats:")) { const rows=obj(data).data; return Array.isArray(rows)&&rows.every(r=>typeof obj(obj(r).attributes).address==="string") && new Set(rows.map(r=>obj(obj(r).attributes).address)).size===rows.length; }
  if(key==="rwa:stock"||key==="rwa:etf") return Array.isArray(data) && data.every(r=>typeof obj(r).id==="string" && obj(r).asset_type===key.slice(4)) && new Set(data.map(r=>obj(r).id)).size===data.length;
  return false;
 }
 async function dataset(key:string,ttl:number,path:string){
  const fallback=()=>{const x=cache.get(key);return x&&now()-x.at<=900_000?x:{data:null,at:0}};
  const current=cache.get(key);if(current&&now()-current.at<ttl)return current;
  if((cooldown.get(key)??0)>now())return fallback();
  let p=pending.get(key);if(!p){p=(async()=>{try{const data=await limitedGet(path);if(!valid(key,data))throw new Error("invalid_response");const result={data,at:now()};cache.set(key,result);return result}catch(error){if(error instanceof RateLimited){const raw=error.retryAfter;const seconds=raw&&/^\d+$/u.test(raw)?Number(raw):null;const until=seconds!==null?now()+seconds*1000:raw?Date.parse(raw):NaN;cooldown.set(key,Math.min(now()+900_000,Math.max(now()+1000,Number.isFinite(until)?until:now()+60_000)))}throw error}})().finally(()=>pending.delete(key));pending.set(key,p)}
  try{return await p}catch{return fallback()}
 }
 const getMarketData: MarketDataProvider["getMarketData"] = async function (){
  const batches=Array.from({length:Math.ceil(assets.length/20)},(_,i)=>assets.slice(i*20,i*20+20));
  // Category prices and metadata share one request; no aggregated price is a mint quote.
  const catalogPromise=dataset("catalog",60_000,"/coins/markets?vs_currency=usd&category=xstocks-ecosystem&order=market_cap_desc&per_page=250&page=1&sparkline=false&price_change_percentage=24h");
  const rwaPromises=(["stock","etf"] as const).map(type=>dataset(`rwa:${type}`,60_000,`/rwas/markets?asset_type=${type}&issuer=xstocks-ecosystem&per_page=250&page=1`));
  const statsPromises=batches.map(async batch=>{
   const addresses=batch.map(a=>a.mint).join(",");
   const stats=await dataset(`stats:${addresses}`,300_000,`/onchain/networks/solana/tokens/multi/${addresses}`);
   return {batch,stats};
  });
  const [catalog,rwas,results]=await Promise.all([catalogPromise,Promise.all(rwaPromises),Promise.all(statsPromises)]);
  const rows=Array.isArray(catalog.data)?catalog.data:[];
  const byId=new Map(rows.map((r:unknown)=>{const x=obj(r);return [x.id,x]}));
  const rwaMaps=rwas.map(d=>new Map((Array.isArray(d.data)?d.data:[]).map((r:unknown)=>{const x=obj(r);return [x.id,x]})));
  const batchByMint=new Map(results.flatMap(result=>result.batch.map(a=>[a.mint,result.stats] as const)));
  const retrievedAt=now();
  const freshnessOf=(d:Dataset,ttl:number):Freshness=>d.data===null?"unavailable":retrievedAt-d.at<ttl?"fresh":"stale";
  const mapped:MarketAsset[]=assets.map(asset=>{
   const stats=batchByMint.get(asset.mint)!;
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
   const timestamp=scope==="individual_xstock"?c.last_updated:scope==="aggregated_rwa"?tokenized.last_updated:null;
   const validTimestamp=typeof timestamp==="string"&&!Number.isNaN(Date.parse(timestamp))?timestamp:null;
   const idMatch=s.address===asset.mint&&(s.coingecko_coin_id==null||s.coingecko_coin_id===asset.coinGeckoId)&&s.decimals===asset.decimals;
   const volume=idMatch?money(obj(s.volume_usd).h24):null,cap=idMatch?money(s.market_cap_usd):null,reserve=idMatch?money(s.total_reserve_in_usd):null,fdv=idMatch?money(s.fdv_usd):null;
   const name=typeof c.name==="string"?c.name:asset.name,imageUrl=image(c.image),hasStats=Boolean(s.address&&idMatch);
   const availability=price!==null&&change!==null&&volume!==null&&cap!==null&&reserve!==null&&fdv!==null&&hasStats&&typeof c.name==="string"&&imageUrl!==null?"available":price!==null||hasStats?"partial":"unavailable";
   const metadataFreshness=freshnessOf(catalog,300_000),priceFreshness=priceData?freshnessOf(priceData,60_000):"unavailable",statisticsFreshness=freshnessOf(stats,300_000);
   const stale=[metadataFreshness,priceFreshness,statisticsFreshness].includes("stale");
   return {assetId:asset.assetId,symbol:asset.symbol,name,classification:asset.classification,network:"solana-mainnet",mint:asset.mint,imageUrl,indicativePriceUsd:price,change24hPercent:change,volume24hUsd:volume,marketCapUsd:cap,liquidityUsd:reserve,fullyDilutedValuationUsd:fdv,retrievedAt:Math.min(catalog.at||retrievedAt,priceData?.at||retrievedAt,stats.at||retrievedAt),metadataRetrievedAt:catalog.at||null,priceRetrievedAt:priceData?.at||null,statisticsRetrievedAt:stats.at||null,providerTimestamp:validTimestamp,providerTimestampSource:validTimestamp?(scope==="individual_xstock"?"coin_last_updated":"rwa_tokenized_last_updated"):null,priceScope:scope,metadataFreshness,priceFreshness,statisticsFreshness,availability,freshness:availability==="unavailable"?"unavailable":stale?"stale":"fresh",priceUnitCompatibility:"unverified",eligibleForValuation:false};
  });
  return {assets:mapped,retrievedAt};
 };
 return { getMarketData };
}
