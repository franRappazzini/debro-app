import {verifiedAssets} from '../../market-data/verified-assets.mts';
import type {Security} from '../identity.mts';
export async function currentSecurities(fetcher:typeof fetch=fetch):Promise<Security[]> {
  const nodes:Record<string,unknown>[]=[];
  let accumulated=0;
  for(let page=0;page<50;page++) {
    const r=await fetcher(`https://api.xstocks.fi/api/v2/public/assets?network=Solana&page=${page}&pageSize=100`,{signal:AbortSignal.timeout(15000),redirect:'error',headers:{Accept:'application/json'}});
    if(!r.ok||!r.headers.get('content-type')?.includes('json')||!r.body)throw Error('catalog_unavailable');
    const limit=10_000_000;if(Number(r.headers.get('content-length'))>limit)throw Error('catalog_unavailable');
    const reader=r.body.getReader(),chunks:Uint8Array[]=[];let bytes=0;
    for(;;){const part=await reader.read();if(part.done)break;bytes+=part.value.length;if(bytes>limit){await reader.cancel();throw Error('catalog_unavailable');}chunks.push(part.value);}
    accumulated+=bytes;if(accumulated>25_000_000)throw Error('catalog_unavailable');
    const buffer=new Uint8Array(bytes);let offset=0;for(const part of chunks){buffer.set(part,offset);offset+=part.length;}
    const body=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(buffer));
    if(!Array.isArray(body.nodes)||body.nodes.length>100||body.page?.currentPage!==page||typeof body.page.hasNextPage!=='boolean')throw Error('catalog_unavailable');
    nodes.push(...body.nodes);if(!body.page.hasNextPage)break;if(!body.nodes.length||page===49)throw Error('catalog_unavailable');
  }
  return verifiedAssets.map(asset=>{
    const matches=nodes.filter(n=>n.symbol===asset.symbol&&n.underlyingSymbol===asset.underlyingSymbol&&n.underlyingIsin===asset.underlyingIsin&&Array.isArray(n.deployments)&&n.deployments.some((d:{network?:unknown;address?:unknown})=>d.network==='Solana'&&d.address===asset.mint));
    const underlying=matches.length===1&&matches[0].underlying&&typeof matches[0].underlying==='object'?matches[0].underlying as {symbol?:unknown;isin?:unknown;exchange?:{abbreviation?:unknown}}:null;
    const exchange=underlying?.symbol===asset.underlyingSymbol&&underlying.isin===asset.underlyingIsin&&typeof underlying.exchange?.abbreviation==='string'?underlying.exchange.abbreviation:null;
    return {assetId:asset.assetId,issuerId:'xstocks-ecosystem',underlyingSymbol:asset.underlyingSymbol,underlyingIsin:asset.underlyingIsin,classification:asset.classification,exchange};
  });
}
