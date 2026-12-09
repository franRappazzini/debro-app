import type postgres from 'postgres';
import {verifiedAssets} from '../../market-data/verified-assets.mts';
import {resolve,hasUnresolvedSecurityIdentity,type Mapping,type Security} from '../identity.mts';
import type {CompanyFacts,Submissions} from '../schema.mts';
import type {createEdgarClient} from '../client.mts';
import {buildFundamentals,fundamentalsVersion} from '../fundamentals/engine.mts';
import {compactFundamentals} from './compact.mts';
import {filingList} from './filings.mts';
import {writeMapping,writeFilings,writeFundamentals,markFailure,writeProgress} from './write.mts';
import {freshnessConfig} from './read.mts';
const reference=['0000320193','0001045810','0001318605','0000789019','0001535527'];
const relevant=(value:unknown)=>Array.isArray(value)?value.filter(f=>f && typeof f==='object' && /^(?:10-K|10-Q)(?:\/A)?$/.test(f.form)).map(f=>`${f.form}:${f.accession}`).sort().join('|'):'';
export async function ingestBatch(tx:postgres.TransactionSql,client:ReturnType<typeof createEdgarClient>,securities:Security[],options:{limit:number;now:Date;env:Record<string,string|undefined>;buildSnapshot?:(mapping:Mapping,facts:CompanyFacts,submissions:Submissions,asOf:string,at:string)=>ReturnType<typeof compactFundamentals>}) {
  if(!Number.isInteger(options.limit)||options.limit<1||options.limit>3)throw Error('Invalid batch size');
  const at=options.now.toISOString(),asOf=at.slice(0,10),limits=freshnessConfig(options.env);
  const registry=await client.registry();if(!registry.ok)return {status:'registry_unavailable',reason:registry.error};
  const stored=new Map((await tx<{asset_id:string;status:string;cik:string|null;security:{mint?:string;underlyingSymbol?:string;underlyingIsin?:string;classification?:string}}[]>`SELECT asset_id,status,cik,security FROM debro_edgar.security_mapping`).map(row=>[row.asset_id,row]));
  const groups=new Map<string,Security[]>();
  for(const security of securities) {
    const asset=verifiedAssets.find(a=>a.assetId===security.assetId);if(!asset)continue;
    const candidate=resolve(security,registry.data),previous=stored.get(asset.assetId);
    if(hasUnresolvedSecurityIdentity(asset) || hasUnresolvedSecurityIdentity(security)) { await writeMapping(tx,asset,{security,status:'unavailable',reason:'Security identity requires corporate-action verification',eligible:false},at); continue; }
    if(candidate.candidateCik && security.exchange) {
      const group=groups.get(candidate.candidateCik)??[];group.push(security);groups.set(candidate.candidateCik,group);
      // A changed registrant must not keep serving the previous issuer's data.
      if(previous?.cik && previous.cik!==candidate.candidateCik) await writeMapping(tx,asset,candidate,at);
    } else if(candidate.status==='unsupported'||candidate.status==='unmapped'||candidate.status==='ambiguous') {
      // A transient registry gap (no match) must not erase a verified mapping for an
      // unchanged security. Genuine ambiguity stays fail-closed (multiple registrants).
      const sameIdentity=!!previous && previous.status==='verified' && previous.security.mint===asset.mint && previous.security.underlyingSymbol===asset.underlyingSymbol && previous.security.underlyingIsin===asset.underlyingIsin && previous.security.classification===asset.classification;
      if(!(sameIdentity && candidate.status==='unmapped')) await writeMapping(tx,asset,candidate,at);
    }
  }
  for(const id of groups.keys())await tx`INSERT INTO debro_edgar.ingestion_progress (cik,state) VALUES (${id},'pending') ON CONFLICT DO NOTHING`;
  const progress=await tx<{cik:string;state:string;retry_after:Date|null}[]>`SELECT cik,state,retry_after FROM debro_edgar.ingestion_progress`;
  const states=new Map(progress.map(p=>[p.cik,p]));
  const eligible=[...groups.keys()].filter(id=>{const p=states.get(id);return !p?.retry_after || p.retry_after.getTime()<=options.now.getTime();}).sort((a,b)=>{const ai=reference.indexOf(a),bi=reference.indexOf(b);return (ai<0?999:ai)-(bi<0?999:bi)||a.localeCompare(b);});
  const processed:string[]=[];
  async function retain(security:Security,mapping:Mapping,id:string):Promise<Mapping> {
    const asset=verifiedAssets.find(a=>a.assetId===security.assetId)!;
    const [previous]=await tx<{cik:string;eligible:boolean;security:{mint?:string;underlyingSymbol?:string;underlyingIsin?:string;classification?:string};evidence:{profile?:Mapping['profile']}}[]>`SELECT cik,eligible,security,evidence FROM debro_edgar.security_mapping WHERE asset_id=${asset.assetId}`;
    if(previous?.cik===id && previous.security.mint===asset.mint && previous.security.underlyingSymbol===asset.underlyingSymbol && previous.security.underlyingIsin===asset.underlyingIsin && previous.security.classification===asset.classification) return {...mapping,eligible:previous.eligible,profile:previous.evidence.profile,reason:'Verified identity; retained prior taxonomy evidence'};
    // A separately verified security may share an already evidenced registrant;
    // this shares issuer-level data only, not share-class comparability.
    const [peer]=await tx<{eligible:boolean}[]>`SELECT eligible FROM debro_edgar.security_mapping WHERE cik=${id} AND asset_id<>${asset.assetId} AND status='verified' AND eligible=true AND evidence->>'profile'='operating' LIMIT 1`;
    return peer && asset.classification==='stock'?{...mapping,eligible:true,profile:'operating',reason:'Verified security; retained shared registrant taxonomy evidence'}:mapping;
  }
  for(const id of eligible.slice(0,options.limit)) {
    processed.push(id);const group=groups.get(id)!;const result=await client.submissions(id);
    if(!result.ok){
      await tx`INSERT INTO debro_edgar.issuer_snapshots (cik,methodology_version,issuer) VALUES (${id},${fundamentalsVersion},${tx.json({cik:id})}) ON CONFLICT DO NOTHING`;
      await tx`UPDATE debro_edgar.issuer_snapshots SET filings_attempted_at=${at}::timestamptz,filings_error=${result.error} WHERE cik=${id} AND methodology_version=${fundamentalsVersion}`;
      await writeProgress(tx,id,'failed',result.error,at,new Date(options.now.getTime()+600000).toISOString());continue;
    }
    const initial=group.map(s=>resolve(s,registry.data,result.data));
    for(let i=0;i<initial.length;i++)if(initial[i].status!=='verified'){const asset=verifiedAssets.find(a=>a.assetId===group[i].assetId)!;await writeMapping(tx,asset,initial[i],at);}
    const verified=initial.find(m=>m.status==='verified');
    if(!verified){await writeProgress(tx,id,'failed','identity_mismatch',at,new Date(options.now.getTime()+86400000).toISOString());continue;}
    const filings=filingList(result.data);
    const [old]=await tx<{filings:unknown;fundamentals:unknown;fundamentals_checked_at:Date|null}[]>`SELECT filings,fundamentals,fundamentals_checked_at FROM debro_edgar.issuer_snapshots WHERE cik=${id} AND methodology_version=${fundamentalsVersion}`;
    const changed=relevant(old?.filings)!==relevant(filings);
    await writeFilings(tx,verified,filings,at);
    const specialized=initial.every(m=>m.status!=='verified'||m.profile==='foreign'||m.profile==='specialized');
    const factsDue=!specialized && (changed||!old?.fundamentals||!old.fundamentals_checked_at||options.now.getTime()-old.fundamentals_checked_at.getTime()>limits.fundamentalsMs);
    let factsResult:Awaited<ReturnType<typeof client.companyFacts>>|null=null;
    if(factsDue)factsResult=await client.companyFacts(id);
    if(factsResult && !factsResult.ok) {
      for(let i=0;i<group.length;i++) if(initial[i].status==='verified') {const asset=verifiedAssets.find(a=>a.assetId===group[i].assetId)!;await writeMapping(tx,asset,await retain(group[i],initial[i],id),at);}
      await markFailure(tx,verified,'fundamentals',factsResult.error,at);
      await writeProgress(tx,id,'partial',factsResult.error,at,new Date(options.now.getTime()+600000).toISOString());continue;
    }
    let wrote=false,invalidSnapshot=false;
    for(let i=0;i<group.length;i++) {
      if(initial[i].status!=='verified')continue;
      const asset=verifiedAssets.find(a=>a.assetId===group[i].assetId)!;
      let mapping:Mapping;
      if(factsResult?.ok) mapping=resolve(group[i],registry.data,result.data,factsResult.data);
      else if(specialized) mapping=initial[i];
      else mapping=await retain(group[i],initial[i],id);
      await writeMapping(tx,asset,mapping,at);
      if(mapping.eligible&&factsResult?.ok&&!wrote&&!invalidSnapshot){
        let data:ReturnType<typeof compactFundamentals>|null=null;
        try {data=options.buildSnapshot?options.buildSnapshot(mapping,factsResult.data,result.data,asOf,at):compactFundamentals(buildFundamentals({mapping,facts:factsResult.data,submissions:result.data,asOf,fetchedAt:at}));}catch{invalidSnapshot=true;}
        if(data){await writeFundamentals(tx,mapping,data,at);wrote=true;}
      }
    }
    if(invalidSnapshot){await markFailure(tx,verified,'fundamentals','invalid_response',at);await writeProgress(tx,id,'partial','invalid_response',at,new Date(options.now.getTime()+600000).toISOString());continue;}
    await writeProgress(tx,id,specialized?'complete':factsResult?.ok&&!wrote?'partial':'complete',factsResult?.ok&&!wrote?'unsupported_profile':null,at,new Date(options.now.getTime()+limits.filingsMs).toISOString());
  }
  const rows=await tx<{asset_id:string;security:{mint?:string;underlyingSymbol?:string;underlyingIsin?:string;classification?:string};status:string;eligible:boolean;cik:string|null;evidence:{profile?:string;reason?:string};populated:boolean;state:string|null;reason:string|null;retry_after:Date|null}[]>`SELECT m.asset_id,m.security,m.status,m.eligible,m.cik,m.evidence,(s.fundamentals IS NOT NULL) AS populated,p.state,p.reason,p.retry_after FROM debro_edgar.security_mapping m LEFT JOIN debro_edgar.issuer_snapshots s ON s.cik=m.cik AND s.methodology_version=${fundamentalsVersion} LEFT JOIN debro_edgar.ingestion_progress p ON p.cik=m.cik`;
  const byAsset=new Map(rows.map(row=>[row.asset_id,row]));
  const coverage=securities.map(security=>{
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
      else if(row.status==='verified'&&(row.evidence.profile==='foreign'||row.evidence.profile==='specialized')){state='unsupported';reason=row.evidence.reason??'specialized_profile';}
      else if(row.state==='partial'){state='partial';reason=row.reason??'partial';}
    }
    return {assetId:security.assetId,cik:row?.cik??null,state,reason,retryAt:row?.retry_after?.toISOString()??null};
  });
  const counts:Record<string,number>={};for(const row of coverage)counts[row.state]=(counts[row.state]??0)+1;
  const currentProgress=await tx<{cik:string;state:string;reason:string|null;retry_after:Date|null}[]>`SELECT cik,state,reason,retry_after FROM debro_edgar.ingestion_progress`;
  const currentIds=new Set(securities.map(s=>s.assetId)),known=rows.filter(r=>currentIds.has(r.asset_id) && r.eligible && groups.has(r.cik??''));
  return {status:'ok',asOf:at,totalAssets:securities.length,distinctCandidates:groups.size,knownEligibleAssets:known.length,knownEligibleRegistrants:new Set(known.map(r=>r.cik)).size,processed,counts,coverage,progress:currentProgress.filter(p=>groups.has(p.cik)).map(p=>({cik:p.cik,state:p.state,reason:p.reason,retryAt:p.retry_after?.toISOString()??null}))};
}
