import { isAddress } from "@solana/kit";
import { parseMint } from "../xstocks/catalog.mts";
export type ReviewedRecord = {
 assetId:string; symbol:string; name:string; mint:string; coinGeckoId:string;
 issuerId:string; tokenIsin:string; underlyingSymbol:string; underlyingIsin:string;
 identitySource:string; verifiedAt:string; decimals:number; tokenProgram:string;
 issuerClassification:"stock"|"etf"|null;
};
const object=(x:unknown):Record<string,unknown> => x && typeof x==="object" && !Array.isArray(x) ? x as Record<string,unknown> : {};
const string=(x:unknown):string => typeof x==="string" ? x : "";
export function validIsin(isin:string) {
 if(!/^[A-Z]{2}[A-Z0-9]{9}[0-9]$/u.test(isin))return false;
 const digits=isin.replace(/[A-Z]/gu,c=>String(c.charCodeAt(0)-55));let sum=0;
 for(let i=digits.length-1;i>=0;i--){let n=Number(digits[i]);if((digits.length-1-i)%2)n*=2;sum+=Math.floor(n/10)+n%10}return sum%10===0;
}
/** Offline, fail-closed join. Account values must come from a verified Mainnet RPC. */
export function reviewRegistry(markets:unknown[],coins:unknown[],issuers:unknown[],accounts:ReadonlyMap<string,unknown>,verifiedAt:string) {
 const exclusions:Record<string,number>={};const reject=(why:string)=>{exclusions[why]=(exclusions[why]??0)+1};
 const count=(items:string[])=>{const m=new Map<string,number>();for(const v of items)m.set(v,(m.get(v)??0)+1);return m};
 const marketIds=count(markets.map(x=>string(object(x).id))), coinIds=count(coins.map(x=>string(object(x).id)));
 const byId=new Map(coins.map(x=>[string(object(x).id),object(x)]));
 const issuerIds=count(issuers.map(x=>string(object(x).id))), issuerSymbols=count(issuers.map(x=>string(object(x).symbol).toLowerCase()));
 let rows:ReviewedRecord[]=[];
 for(const value of markets){
  const id=string(object(value).id), coin=byId.get(id);
  if(!id||marketIds.get(id)!==1||coinIds.get(id)!==1||!coin){reject("ambiguous CoinGecko ID");continue}
  const mint=string(object(coin.platforms).solana);if(!mint){reject("no Solana deployment");continue}
  if(!isAddress(mint)){reject("invalid Solana address");continue}
  const matches=issuers.filter(x=>{const ds=object(x).deployments;return Array.isArray(ds)&&ds.some(d=>object(d).network==="Solana"&&object(d).address===mint)});
  if(matches.length!==1){reject("missing or ambiguous issuer mint");continue}
  const a=object(matches[0]),under=object(a.underlying),ds=(a.deployments as unknown[]).map(object).filter(d=>d.network==="Solana");
  const symbol=string(a.symbol),name=string(a.name),issuerId=string(a.id),tokenIsin=string(a.isin),underlyingIsin=string(a.underlyingIsin),underlyingSymbol=string(under.symbol);
  if(a.isTradingHalted!==false||object(a.trading).isTradingHalted!==false){reject("halted or unknown status");continue}
  if(issuerIds.get(issuerId)!==1||issuerSymbols.get(symbol.toLowerCase())!==1){reject("conflicting issuer identity");continue}
  if(ds.length!==1||ds[0].address!==mint||ds[0].chainId!=null||!issuerId||!name||!underlyingSymbol||!validIsin(tokenIsin)||!validIsin(underlyingIsin)||under.isin!==underlyingIsin||!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/u.test(symbol)){reject("unresolved issuer identity");continue}
  const info=parseMint(accounts.get(mint));if(!info){reject("unverified mint account");continue}
  rows.push({assetId:symbol.toLowerCase(),symbol,name,mint,coinGeckoId:id,issuerId,tokenIsin,underlyingSymbol,underlyingIsin,identitySource:`https://api.xstocks.fi/api/v2/public/assets/${encodeURIComponent(symbol)}`,verifiedAt,decimals:info.decimals,tokenProgram:info.tokenProgram,issuerClassification:under.type==="Equity"?"stock":under.type==="ETF"?"etf":null});
 }
 const fields=["assetId","mint","coinGeckoId","issuerId","underlyingIsin"] as const;
 const counts=fields.map(field=>count(rows.map(x=>x[field])));
 rows=rows.filter(row=>{if(fields.some((field,i)=>counts[i].get(row[field])!==1)){reject("conflicting identity");return false}return true});
 rows.sort((a,b)=>a.assetId<b.assetId?-1:a.assetId>b.assetId?1:0);
 return {rows,exclusions};
}
