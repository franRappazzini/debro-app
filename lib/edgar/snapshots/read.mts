import {hasUnresolvedSecurityIdentity} from '../identity.mts';
import type { VerifiedAsset } from '../../market-data/verified-assets.mts';
import {fundamentalsVersion} from '../fundamentals/engine.mts';
import { archiveUrl, type Filing } from './filings.mts';
export type SnapshotRow = { security: Record<string,unknown>; status:string; cik:string|null; eligible:boolean; evidence:Record<string,unknown>; checked_at:Date|string; fundamentals:unknown; fundamentals_methodology_version:string|null; fundamentals_checked_at:Date|string|null; fundamentals_built_at:Date|string|null; fundamentals_attempted_at:Date|string|null; fundamentals_error:string|null; filings:unknown; filings_checked_at:Date|string|null; filings_built_at:Date|string|null; filings_attempted_at:Date|string|null; filings_error:string|null };
export type Freshness = { mappingMs:number; fundamentalsMs:number; filingsMs:number };
// Display freshness only. These thresholds never decide whether a scheduled
// pass may check a registrant.
export const defaultFreshness:Freshness={mappingMs:30*86400000,fundamentalsMs:8*86400000,filingsMs:96*3600000};
export function freshnessConfig(env:Record<string,string|undefined>):Freshness {
  function read(name:string,fallback:number) {const value=env[name];if(value===undefined)return fallback;const ms=Number(value);return Number.isSafeInteger(ms)&&ms>=3600000&&ms<=90*86400000?ms:fallback;}
  return {mappingMs:read('SEC_EDGAR_MAPPING_FRESH_MS',defaultFreshness.mappingMs),fundamentalsMs:read('SEC_EDGAR_FACTS_FRESH_MS',defaultFreshness.fundamentalsMs),filingsMs:read('SEC_EDGAR_FILINGS_FRESH_MS',defaultFreshness.filingsMs)};
}
const timestamp=(value:Date|string|null)=>value===null?null:new Date(value).getTime();
function state(data:unknown, checked:Date|string|null, attempted:Date|string|null, error:string|null, ttl:number, now:number) {
  const observed=timestamp(checked),lastAttempt=timestamp(attempted);
  const safeAttempt=lastAttempt!==null && Number.isFinite(lastAttempt) && lastAttempt<=now+60000?new Date(lastAttempt).toISOString():null;
  if(data==null||observed===null||!Number.isFinite(observed)||observed>now+60000) return {status:'pending' as const,checkedAt:null,attemptedAt:safeAttempt,reason:error?'refresh_failed':null};
  const failed=!!error && lastAttempt!==null && Number.isFinite(lastAttempt) && lastAttempt>=observed;
  return {status:failed||now-observed>ttl?'stale' as const:'available' as const,checkedAt:new Date(observed).toISOString(),attemptedAt:safeAttempt,reason:failed?'refresh_failed':null};
}
function safeFilings(value:unknown,id:string):Filing[] {
  if(!Array.isArray(value))return [];
  const validDate=(v:unknown)=>typeof v==='string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().slice(0,10)===v;
  const rows=value.filter((f):f is Filing=>{if(!f||typeof f!=='object'||typeof f.documentUrl!=='string'||typeof f.accession!=='string'||typeof f.form!=='string'||!validDate(f.filingDate)||!(f.reportDate===null||validDate(f.reportDate)))return false;try{const u=new URL(f.documentUrl),doc=u.pathname.split('/').at(-1)??'';return archiveUrl(id,f.accession,doc)===u.href && /^(?:10-K|10-Q|20-F|40-F|6-K|8-K|DEF 14A)(?:\/A)?$/.test(f.form);}catch{return false;}});
  rows.sort((a,b)=>b.filingDate.localeCompare(a.filingDate)||b.accession.localeCompare(a.accession));const seen=new Set<string>();return rows.filter(f=>{if(seen.has(f.accession))return false;seen.add(f.accession);return true;}).slice(0,150);
}
export function readSnapshot(asset:VerifiedAsset,row:SnapshotRow|null,now=Date.now(),limits=defaultFreshness) {
  if(hasUnresolvedSecurityIdentity(asset))return {assetId:asset.assetId,status:'unavailable' as const,reason:'security_identity_unverified'};
  if(!row)return {assetId:asset.assetId,status:'pending' as const,reason:'mapping_pending'};
  const s=row.security,stamp=timestamp(row.checked_at);
  if(s.assetId!==asset.assetId||s.mint!==asset.mint||s.underlyingSymbol!==asset.underlyingSymbol||s.underlyingIsin!==asset.underlyingIsin||s.classification!==asset.classification) return {assetId:asset.assetId,status:'unavailable' as const,reason:'security_identity_changed'};
  if(row.status!=='verified'||!row.cik) return {assetId:asset.assetId,status:row.status==='unsupported'?'unsupported' as const:row.status==='ambiguous'?'ambiguous' as const:row.status==='unavailable'||row.status==='unmapped'?'unavailable' as const:'pending' as const,reason:row.status==='unmapped'?'issuer_unmapped':row.status==='unsupported'?(asset.classification==='etf'?'fund_profile':'classification_unknown'):'issuer_unverified'};
  const registrant=row.evidence.registrant;
  if(!registrant||typeof registrant!=='object'||!('cik' in registrant)||registrant.cik!==row.cik)return {assetId:asset.assetId,status:'unavailable' as const,reason:'issuer_identity_mismatch'};
  if(stamp===null||!Number.isFinite(stamp)||stamp>now+60000)return {assetId:asset.assetId,status:'unavailable' as const,reason:'mapping_stale'};
  // An expired mapping must not blank independently fresh fundamentals/filings.
  const mappingStale=now-stamp>limits.mappingMs;
  const payload=row.fundamentals;
  const mismatch=payload!=null && (typeof payload!=='object'||!('issuer' in payload)||!payload.issuer||typeof payload.issuer!=='object'||!('cik' in payload.issuer)||payload.issuer.cik!==row.cik);
  const oldVersion=row.fundamentals!=null && row.fundamentals_methodology_version!==fundamentalsVersion;
  const fundamentals=mismatch?{status:'unavailable' as const,checkedAt:null,attemptedAt:null,reason:'identity_mismatch'}:state(row.fundamentals,row.fundamentals_checked_at,row.fundamentals_attempted_at,row.fundamentals_error,limits.fundamentalsMs,now);
  const filings=state(row.filings,row.filings_checked_at,row.filings_attempted_at,row.filings_error,limits.filingsMs,now);
  if(oldVersion && fundamentals.status!=='pending' && fundamentals.status!=='unavailable') {fundamentals.status='stale';fundamentals.reason='methodology_version_changed';}
  const eligible=row.eligible && asset.classification==='stock';
  const evidenceReason=String(row.evidence.reason??'');
  const noEvidence=['unsupported_taxonomy','no_supported_facts','unsupported_unit','conflicting_observations','unsupported_period_or_form'].includes(evidenceReason);
  const ineligibleStatus=asset.classification!=='stock'||noEvidence?'unsupported' as const:'pending' as const;
  let status: 'available'|'stale'|'pending'|'unsupported'|'unavailable'|'ambiguous' = eligible?fundamentals.status:ineligibleStatus;
  if(mappingStale && status==='available') status='stale';
  return {assetId:asset.assetId,status,reason:mappingStale && status==='stale' ? 'mapping_stale' : noEvidence && !eligible ? evidenceReason : null,source:'SEC EDGAR',issuer:row.evidence,security:{ticker:asset.underlyingSymbol,isin:asset.underlyingIsin,exchange:s.exchange??null},
    fundamentals:eligible?{...fundamentals,builtAt:row.fundamentals_built_at,data:fundamentals.status==='pending'||fundamentals.status==='unavailable'?null:row.fundamentals}:null,
    filings:{...filings,builtAt:row.filings_built_at,data:filings.status==='pending'?[]:safeFilings(row.filings,row.cik)}};
}
