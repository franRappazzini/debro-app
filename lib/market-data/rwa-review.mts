export type RwaIdentity = { assetId:string; coinGeckoId:string; mint:string };
export type RwaMapping = { assetId:string; coinGeckoId:string; mint:string; rwaId:string; issuerId:"xstocks-ecosystem"; classification:"stock"|"etf"; verifiedAt:string };
const obj=(x:unknown):Record<string,unknown>=>x!==null&&typeof x==="object"&&!Array.isArray(x)?x as Record<string,unknown>:{};
export function reviewRwaMappings(assets:readonly RwaIdentity[],markets:readonly unknown[],details:Readonly<Record<string,unknown>>,verifiedAt:string){
 const byCoin=new Map(assets.map(a=>[a.coinGeckoId,a])); const candidates:RwaMapping[]=[];
 for(const entry of markets){
  const row=obj(entry),id=row.id,type=row.asset_type;
  if(typeof id!=="string"||!id||(type!=="stock"&&type!=="etf"))continue;
  const detail=obj(details[id]);if(detail.id!==id||detail.asset_type!==type||!Array.isArray(detail.tokens))continue;
  for(const item of detail.tokens){const token=obj(item),coin=token.id,asset=typeof coin==="string"?byCoin.get(coin):undefined;
   if(!asset||obj(token.issuer_details).id!=="xstocks-ecosystem"||obj(token.platforms).solana!==asset.mint)continue;
   candidates.push({...asset,rwaId:id,issuerId:"xstocks-ecosystem",classification:type,verifiedAt});
  }
 }
 const counts=new Map<string,number>();for(const x of candidates)counts.set(x.assetId,(counts.get(x.assetId)??0)+1);
 return candidates.filter(x=>counts.get(x.assetId)===1).sort((a,b)=>a.assetId<b.assetId?-1:a.assetId>b.assetId?1:0);
}
