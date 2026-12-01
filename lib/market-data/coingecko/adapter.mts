import { cgGet } from "./client.mts";
import { verifiedAssets } from "../verified-assets.mts";
import type { MarketAsset } from "../contract.mts";
const cgImageHosts=new Set(["coin-images.coingecko.com","assets.coingecko.com","assets.geckoterminal.com"]);
export function money(value:unknown):string|null{if(typeof value!=="string"&&typeof value!=="number")return null;const n=typeof value==="number"?value:Number(value);return Number.isFinite(n)&&n>=0?String(value):null}
function percent(value:unknown):string|null{if(typeof value!=="string"&&typeof value!=="number")return null;const n=typeof value==="number"?value:Number(value);return Number.isFinite(n)?String(value):null}
function obj(v:unknown):Record<string,unknown>{return v!==null&&typeof v==="object"&&!Array.isArray(v)?v as Record<string,unknown>: {}}
function image(value:unknown):string|null{try{const u=new URL(String(value));return u.protocol==="https:"&&cgImageHosts.has(u.hostname)?u.toString():null}catch{return null}}
type Dataset={data:unknown;at:number};
export function createCoinGeckoAdapter({fetcher=fetch,now=Date.now}:{fetcher?:typeof fetch;now?:()=>number}={}){
 const cache=new Map<string,Dataset>(),pending=new Map<string,Promise<Dataset>>();
 async function dataset(key:string,ttl:number,path:string){const current=cache.get(key);if(current&&now()-current.at<ttl)return current;let p=pending.get(key);if(!p){p=(async()=>({data:await cgGet(path,fetcher),at:now()}))().then(v=>{cache.set(key,v);return v}).finally(()=>pending.delete(key));pending.set(key,p)}try{return await p}catch{const stale=cache.get(key);if(stale&&now()-stale.at<=900_000)return stale;return {data:null,at:0}}}
 return async function getMarketData(){
  const [catalog,prices,stats]=await Promise.all([
   dataset("catalog",300_000,"/coins/markets?vs_currency=usd&category=xstocks-ecosystem&order=market_cap_desc&per_page=250&page=1&sparkline=false"),
   dataset("prices",60_000,`/onchain/simple/networks/solana/token_price/${verifiedAssets.map(a=>a.mint).join(",")}?include_market_cap=true&include_24hr_vol=true&include_24hr_price_change=true`),
   dataset("stats",300_000,`/onchain/networks/solana/tokens/multi/${verifiedAssets.map(a=>a.mint).join(",")}`),
  ]);
  const rows=Array.isArray(catalog.data)?catalog.data:[], ca=obj(prices.data);const priceAttrs=obj(obj(ca.data).attributes);const simple=obj(stats.data);const records=Array.isArray(simple.data)?simple.data:[];
  const byId=new Map(rows.map((r:unknown)=>{const x=obj(r);return [x.id,x]}));const byMint=new Map(records.map((r:unknown)=>{const x=obj(r),a=obj(x.attributes);return [a.address,a]}));
  const retrievedAt=now();const catalogFresh=catalog.data!==null&&retrievedAt-catalog.at<300_000,priceFresh=prices.data!==null&&retrievedAt-prices.at<60_000,statsFresh=stats.data!==null&&retrievedAt-stats.at<300_000;
  const assets:MarketAsset[]=verifiedAssets.map(asset=>{const c=obj(byId.get(asset.coinGeckoId)),s=obj(byMint.get(asset.mint));const idMatch=s.address===asset.mint&&(s.coingecko_coin_id==null||s.coingecko_coin_id===asset.coinGeckoId);const decimals=s.decimals===8;const tokenPrices=obj(priceAttrs.token_prices),changes=obj(priceAttrs.h24_price_change_percentage);const price=idMatch&&decimals?money(tokenPrices[asset.mint]):null;const change=idMatch&&decimals?percent(changes[asset.mint]):null;const volume=idMatch&&decimals?money(obj(s.volume_usd).h24):null;const cap=idMatch&&decimals?money(s.market_cap_usd):null;const reserve=idMatch&&decimals?money(s.total_reserve_in_usd):null;const fdv=idMatch&&decimals?money(s.fdv_usd):null;const name=typeof c.name==="string"?c.name:asset.name;const imageUrl=image(c.image);const hasStats=Boolean(s.address&&idMatch&&decimals);const availability=price!==null&&hasStats?"available":price!==null||hasStats?"partial":"unavailable";const stale=(!catalogFresh||!priceFresh||!statsFresh);return {assetId:asset.assetId,symbol:asset.symbol,name,classification:asset.classification,network:"solana-mainnet",mint:asset.mint,imageUrl,indicativePriceUsd:price,change24hPercent:change,volume24hUsd:volume,marketCapUsd:cap,liquidityUsd:reserve,fullyDilutedValuationUsd:fdv,retrievedAt:Math.min(catalog.at||retrievedAt,prices.at||retrievedAt,stats.at||retrievedAt),metadataRetrievedAt:catalog.at||null,priceRetrievedAt:prices.at||null,statisticsRetrievedAt:stats.at||null,providerTimestamp:typeof s.last_trade_timestamp==="string"?s.last_trade_timestamp:null,availability,freshness:stale?(catalog.data||prices.data||stats.data?"stale":"unavailable"):availability==="unavailable"?"unavailable":"fresh",priceUnitCompatibility:"unverified",eligibleForValuation:false};});
  return {assets,retrievedAt};
 }
}
