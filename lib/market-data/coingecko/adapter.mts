import { cgGet, RateLimited } from "./client.mts";
import { verifiedAssets } from "../verified-assets.mts";
import type { MarketAsset, MarketDataProvider, Freshness } from "../contract.mts";
const cgImageHosts=new Set(["coin-images.coingecko.com","assets.coingecko.com","assets.geckoterminal.com"]);
function decimal(value:unknown):string|null{if(typeof value!=="string"&&typeof value!=="number")return null;const s=String(value);if(!/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/u.test(s)||!Number.isFinite(Number(s)))return null;return s}
export function money(value:unknown):string|null{const s=decimal(value);return s!==null&&(!s.startsWith("-")||!/[1-9]/u.test(s.split(/[eE]/u)[0]))?s:null}
function percent(value:unknown):string|null{return decimal(value)}
function obj(v:unknown):Record<string,unknown>{return v!==null&&typeof v==="object"&&!Array.isArray(v)?v as Record<string,unknown>: {}}
function image(value:unknown):string|null{try{const u=new URL(String(value));return u.protocol==="https:"&&cgImageHosts.has(u.hostname)?u.toString():null}catch{return null}}
type Dataset={data:unknown;at:number};
export function createCoinGeckoAdapter({fetcher=fetch,now=Date.now}:{fetcher?:typeof fetch;now?:()=>number}={}){
 const cache=new Map<string,Dataset>(),pending=new Map<string,Promise<Dataset>>(), cooldown=new Map<string,number>();
 function valid(key:string,data:unknown):boolean {
  if(key==="catalog") return Array.isArray(data) && data.every(r=>typeof obj(r).id==="string" && typeof obj(r).name==="string") && new Set(data.map(r=>obj(r).id)).size===data.length;
  if(key==="stats") { const rows=obj(data).data; return Array.isArray(rows)&&rows.every(r=>typeof obj(obj(r).attributes).address==="string") && new Set(rows.map(r=>obj(obj(r).attributes).address)).size===rows.length; }
  const attrs=obj(obj(obj(data).data).attributes); return attrs.token_prices!==null && typeof attrs.token_prices==="object" && !Array.isArray(attrs.token_prices) && attrs.h24_price_change_percentage!==null && typeof attrs.h24_price_change_percentage==="object" && !Array.isArray(attrs.h24_price_change_percentage);
 }
 async function dataset(key:string,ttl:number,path:string){
  const fallback=()=>{const x=cache.get(key);return x&&now()-x.at<=900_000?x:{data:null,at:0}};
  const current=cache.get(key);if(current&&now()-current.at<ttl)return current;
  if((cooldown.get(key)??0)>now())return fallback();
  let p=pending.get(key);if(!p){p=(async()=>{try{const data=await cgGet(path,fetcher);if(!valid(key,data))throw new Error("invalid_response");const result={data,at:now()};cache.set(key,result);return result}catch(error){if(error instanceof RateLimited){const raw=error.retryAfter;const seconds=raw&&/^\d+$/u.test(raw)?Number(raw):null;const until=seconds!==null?now()+seconds*1000:raw?Date.parse(raw):NaN;cooldown.set(key,Math.min(now()+900_000,Math.max(now()+1000,Number.isFinite(until)?until:now()+60_000)))}throw error}})().finally(()=>pending.delete(key));pending.set(key,p)}
  try{return await p}catch{return fallback()}
 }
 const getMarketData: MarketDataProvider["getMarketData"] = async function (){
  const [catalog,prices,stats]=await Promise.all([
   dataset("catalog",300_000,"/coins/markets?vs_currency=usd&category=xstocks-ecosystem&order=market_cap_desc&per_page=250&page=1&sparkline=false"),
   dataset("prices",60_000,`/onchain/simple/networks/solana/token_price/${verifiedAssets.map(a=>a.mint).join(",")}?include_market_cap=true&include_24hr_vol=true&include_24hr_price_change=true`),
   dataset("stats",300_000,`/onchain/networks/solana/tokens/multi/${verifiedAssets.map(a=>a.mint).join(",")}`),
  ]);
  const rows=Array.isArray(catalog.data)?catalog.data:[], ca=obj(prices.data);const priceAttrs=obj(obj(ca.data).attributes);const simple=obj(stats.data);const records=Array.isArray(simple.data)?simple.data:[];
  const byId=new Map(rows.map((r:unknown)=>{const x=obj(r);return [x.id,x]}));const byMint=new Map(records.map((r:unknown)=>{const x=obj(r),a=obj(x.attributes);return [a.address,a]}));
  const retrievedAt=now();const catalogFresh=catalog.data!==null&&retrievedAt-catalog.at<300_000,priceFresh=prices.data!==null&&retrievedAt-prices.at<60_000,statsFresh=stats.data!==null&&retrievedAt-stats.at<300_000;
  const assets:MarketAsset[]=verifiedAssets.map(asset=>{const c=obj(byId.get(asset.coinGeckoId)),s=obj(byMint.get(asset.mint));const idMatch=s.address===asset.mint&&(s.coingecko_coin_id==null||s.coingecko_coin_id===asset.coinGeckoId);const decimals=s.decimals===8;const tokenPrices=obj(priceAttrs.token_prices),changes=obj(priceAttrs.h24_price_change_percentage);const price=idMatch&&decimals?money(tokenPrices[asset.mint]):null;const change=idMatch&&decimals?percent(changes[asset.mint]):null;const volume=idMatch&&decimals?money(obj(s.volume_usd).h24):null;const cap=idMatch&&decimals?money(s.market_cap_usd):null;const reserve=idMatch&&decimals?money(s.total_reserve_in_usd):null;const fdv=idMatch&&decimals?money(s.fdv_usd):null;const name=typeof c.name==="string"?c.name:asset.name;const imageUrl=image(c.image);const hasStats=Boolean(s.address&&idMatch&&decimals);const availability=price!==null&&change!==null&&volume!==null&&cap!==null&&reserve!==null&&fdv!==null&&hasStats&&typeof c.name==="string"&&image(c.image)!==null?"available":price!==null||hasStats?"partial":"unavailable";const freshnessOf=(d:Dataset,fresh:boolean):Freshness=>d.data===null?"unavailable":fresh?"fresh":"stale";const metadataFreshness=freshnessOf(catalog,catalogFresh),priceFreshness=freshnessOf(prices,priceFresh),statisticsFreshness=freshnessOf(stats,statsFresh);const states=[metadataFreshness,priceFreshness,statisticsFreshness];const stale=states.includes("stale");return {assetId:asset.assetId,symbol:asset.symbol,name,classification:asset.classification,network:"solana-mainnet",mint:asset.mint,imageUrl,indicativePriceUsd:price,change24hPercent:change,volume24hUsd:volume,marketCapUsd:cap,liquidityUsd:reserve,fullyDilutedValuationUsd:fdv,retrievedAt:Math.min(catalog.at||retrievedAt,prices.at||retrievedAt,stats.at||retrievedAt),metadataRetrievedAt:catalog.at||null,priceRetrievedAt:prices.at||null,statisticsRetrievedAt:stats.at||null,providerTimestamp:typeof c.last_updated==="string"&&!Number.isNaN(Date.parse(c.last_updated))?c.last_updated:null,providerTimestampSource:typeof c.last_updated==="string"&&!Number.isNaN(Date.parse(c.last_updated))?"metadata_last_updated":null,metadataFreshness,priceFreshness,statisticsFreshness,availability,freshness:availability==="unavailable"?"unavailable":stale?"stale":"fresh",priceUnitCompatibility:"unverified",eligibleForValuation:false};});
  return {assets,retrievedAt};
 };
 return { getMarketData };
}
