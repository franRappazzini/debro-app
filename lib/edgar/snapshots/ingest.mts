import type postgres from 'postgres';
import {verifiedAssets} from '../../market-data/verified-assets.mts';
import {resolve,hasUnresolvedSecurityIdentity,type Security} from '../identity.mts';
import type {createEdgarClient} from '../client.mts';
import {fundamentalsVersion} from '../fundamentals/engine.mts';
import {snapshotSchemaVersion} from './compact.mts';
import {hasMode,isReported,seriesFor,type CompactFundamentals,type Mode} from './view.mts';
import {writeMapping} from './write.mts';
import {freshnessConfig} from './read.mts';
import {groupByRegistrant,processRegistrant,type BuildSnapshot,type ProcessMode} from './process.mts';

export type Coverage = {assetId:string;cik:string|null;state:string;reason:string;metricCount:number|null;retryAt:string|null};

export async function coverageFor(tx:postgres.TransactionSql,securities:Security[]):Promise<Coverage[]> {
  const rows=await tx<{asset_id:string;security:{mint?:string;underlyingSymbol?:string;underlyingIsin?:string;classification?:string};status:string;eligible:boolean;cik:string|null;evidence:{profile?:string;reason?:string};fundamentals:CompactFundamentals|null;populated:boolean;state:string|null;reason:string|null;retry_after:Date|null}[]>`SELECT m.asset_id,m.security,m.status,m.eligible,m.cik,m.evidence,s.fundamentals,(s.fundamentals IS NOT NULL) AS populated,p.state,p.reason,p.retry_after FROM debro_edgar.security_mapping m LEFT JOIN LATERAL (SELECT fundamentals FROM debro_edgar.issuer_snapshots s WHERE s.cik=m.cik AND s.fundamentals IS NOT NULL AND s.fundamentals->>'schemaVersion'=${snapshotSchemaVersion} ORDER BY (s.methodology_version=${fundamentalsVersion}) DESC,s.fundamentals_checked_at DESC NULLS LAST LIMIT 1) s ON true LEFT JOIN debro_edgar.ingestion_progress p ON p.cik=m.cik`;
  const byAsset=new Map(rows.map(row=>[row.asset_id,row]));
  return securities.map(security=>{
    const row=byAsset.get(security.assetId),asset=verifiedAssets.find(a=>a.assetId===security.assetId)!;
    const identityMatches=!!row && row.security.mint===asset.mint && row.security.underlyingSymbol===asset.underlyingSymbol && row.security.underlyingIsin===asset.underlyingIsin && row.security.classification===asset.classification;
    let state='pending',reason='mapping_pending';
    if(hasUnresolvedSecurityIdentity(asset) || hasUnresolvedSecurityIdentity(security)){state='unavailable';reason='security_identity_unverified';}
    else if(asset.classification!=='stock'){state='unsupported';reason='fund_or_unknown_security';}
    else if(!security.exchange){reason='exchange_unavailable';}
    else if(row && identityMatches) {
      if(row.status==='ambiguous'||row.status==='unmapped'||row.status==='unsupported'){state=row.status;reason=row.evidence.reason??row.status;}
      else if(row.state==='failed'){state='failed';reason=row.reason??'refresh_failed';}
      else if(row.status==='verified'&&row.eligible&&row.populated){state=row.state==='partial'?'partial':'populated';reason=row.reason??'verified_snapshot';}
      else if(row.state==='partial'){state='partial';reason=row.reason??'partial';}
    }
    let metricCount:number|null=null;
    if(identityMatches && row?.status==='verified' && row.eligible && row.fundamentals && !hasUnresolvedSecurityIdentity(asset)) {
      try {
        const ids=new Set<string>();
        for(const mode of ['annual','quarterly','ttm'] as Mode[]) if(hasMode(row.fundamentals,mode)) for(const [id,points] of Object.entries(seriesFor(row.fundamentals,mode))) if(points.some(isReported)) ids.add(id);
        metricCount=ids.size;
      } catch { /* A corrupt stored payload is not coverage evidence. */ }
    }
    return {assetId:security.assetId,cik:row?.cik??null,state,reason,metricCount,retryAt:row?.retry_after?.toISOString()??null};
  });
}

export async function ingestBatch(tx:postgres.TransactionSql,client:ReturnType<typeof createEdgarClient>,securities:Security[],options:{limit:number;now:Date;env:Record<string,string|undefined>;mode?:ProcessMode;buildSnapshot?:BuildSnapshot}) {
  if(!Number.isInteger(options.limit)||options.limit<1||options.limit>3)throw Error('Invalid batch size');
  const at=options.now.toISOString(),limits=freshnessConfig(options.env),mode=options.mode??'incremental';
  const registry=await client.registry();if(!registry.ok)return {status:'registry_unavailable',reason:registry.error};
  const stored=new Map((await tx<{asset_id:string;status:string;cik:string|null;security:{mint?:string;underlyingSymbol?:string;underlyingIsin?:string;classification?:string}}[]>`SELECT asset_id,status,cik,security FROM debro_edgar.security_mapping`).map(row=>[row.asset_id,row]));
  for(const security of securities) {
    const asset=verifiedAssets.find(a=>a.assetId===security.assetId);if(!asset)continue;
    const candidate=resolve(security,registry.data),previous=stored.get(asset.assetId);
    if(hasUnresolvedSecurityIdentity(asset) || hasUnresolvedSecurityIdentity(security)) { await writeMapping(tx,asset,{security,status:'unavailable',reason:'Security identity requires corporate-action verification',eligible:false},at); continue; }
    if(candidate.candidateCik && security.exchange) {
      // A changed registrant must not keep serving the previous issuer's data.
      if(previous?.cik && previous.cik!==candidate.candidateCik) await writeMapping(tx,asset,candidate,at);
    } else if(candidate.status==='unsupported'||candidate.status==='unmapped'||candidate.status==='ambiguous') {
      // A transient registry gap (no match) must not erase a verified mapping for an
      // unchanged security. Genuine ambiguity stays fail-closed (multiple registrants).
      const sameIdentity=!!previous && previous.status==='verified' && previous.security.mint===asset.mint && previous.security.underlyingSymbol===asset.underlyingSymbol && previous.security.underlyingIsin===asset.underlyingIsin && previous.security.classification===asset.classification;
      if(!(sameIdentity && candidate.status==='unmapped')) await writeMapping(tx,asset,candidate,at);
    }
  }
  const groups=groupByRegistrant(securities,registry.data);
  for(const id of groups.keys())await tx`INSERT INTO debro_edgar.ingestion_progress (cik,state) VALUES (${id},'pending') ON CONFLICT DO NOTHING`;
  const progress=await tx<{cik:string;state:string;retry_after:Date|null;current:boolean}[]>`SELECT p.cik,p.state,p.retry_after,EXISTS(SELECT 1 FROM debro_edgar.issuer_snapshots s WHERE s.cik=p.cik AND s.methodology_version=${fundamentalsVersion}) AS current FROM debro_edgar.ingestion_progress p`;
  const states=new Map(progress.map(p=>[p.cik,p]));
  const reference=['0000320193','0001045810','0001318605','0000789019','0001535527'];
  const eligible=[...groups.keys()].filter(id=>{const p=states.get(id);return mode==='full' || (!p?.current && p?.state==='complete') || !p?.retry_after || p.retry_after.getTime()<=options.now.getTime();}).sort((a,b)=>{const ai=reference.indexOf(a),bi=reference.indexOf(b);return (ai<0?999:ai)-(bi<0?999:bi)||a.localeCompare(b);});
  const processed:string[]=[];
  for(const id of eligible.slice(0,options.limit)) {
    processed.push(id);
    await processRegistrant(tx,client,{id,group:groups.get(id)!,registry:registry.data,mode,now:options.now,limits,buildSnapshot:options.buildSnapshot});
  }
  const coverage=await coverageFor(tx,securities);
  const counts:Record<string,number>={};for(const row of coverage)counts[row.state]=(counts[row.state]??0)+1;
  const currentProgress=await tx<{cik:string;state:string;reason:string|null;retry_after:Date|null}[]>`SELECT cik,state,reason,retry_after FROM debro_edgar.ingestion_progress`;
  const currentIds=new Set(securities.map(s=>s.assetId)),known=(await tx<{asset_id:string;eligible:boolean;cik:string|null}[]>`SELECT asset_id,eligible,cik FROM debro_edgar.security_mapping`).filter(r=>currentIds.has(r.asset_id) && r.eligible && groups.has(r.cik??''));
  return {status:'ok',asOf:at,totalAssets:securities.length,distinctCandidates:groups.size,knownEligibleAssets:known.length,knownEligibleRegistrants:new Set(known.map(r=>r.cik)).size,processed,counts,coverage,progress:currentProgress.filter(p=>groups.has(p.cik)).map(p=>({cik:p.cik,state:p.state,reason:p.reason,retryAt:p.retry_after?.toISOString()??null}))};
}
