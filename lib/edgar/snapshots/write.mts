import type postgres from 'postgres';
import type { VerifiedAsset } from '../../market-data/verified-assets.mts';
import type { Mapping } from '../identity.mts';
import {fundamentalsVersion} from '../fundamentals/engine.mts';
import type { Filing } from './filings.mts';
import type { compactFundamentals } from './compact.mts';
const version=fundamentalsVersion;
const json=(sql:postgres.TransactionSql,value:unknown)=>sql.json(JSON.parse(JSON.stringify(value)));
export async function writeMapping(sql:postgres.TransactionSql,asset:VerifiedAsset,mapping:Mapping,at:string) {
  const security={...mapping.security,mint:asset.mint},registrant=mapping.registrant??null;
  await sql`INSERT INTO debro_edgar.security_mapping (asset_id,security,status,cik,eligible,evidence,checked_at)
    VALUES (${asset.assetId},${json(sql,security)},${mapping.status},${registrant?.cik??null},${mapping.eligible},${json(sql,{registrant,reason:mapping.reason,profile:mapping.profile??null})},${at}::timestamptz)
    ON CONFLICT (asset_id) DO UPDATE SET security=EXCLUDED.security,status=EXCLUDED.status,cik=EXCLUDED.cik,eligible=EXCLUDED.eligible,evidence=EXCLUDED.evidence,checked_at=EXCLUDED.checked_at`;
}
export async function writeFilings(sql:postgres.TransactionSql,mapping:Mapping,filings:Filing[],at:string) {
  if(mapping.status!=='verified'||!mapping.registrant)throw Error('verified issuer required');
  await sql`INSERT INTO debro_edgar.issuer_snapshots (cik,methodology_version,issuer,filings,filings_checked_at,filings_built_at,filings_attempted_at,filings_error)
    VALUES (${mapping.registrant.cik},${version},${json(sql,mapping.registrant)},${json(sql,filings)},${at}::timestamptz,${at}::timestamptz,${at}::timestamptz,NULL)
    ON CONFLICT (cik,methodology_version) DO UPDATE SET issuer=EXCLUDED.issuer,filings=EXCLUDED.filings,filings_checked_at=EXCLUDED.filings_checked_at,filings_built_at=EXCLUDED.filings_built_at,filings_attempted_at=EXCLUDED.filings_attempted_at,filings_error=NULL`;
}
export async function writeFundamentals(sql:postgres.TransactionSql,mapping:Mapping,data:ReturnType<typeof compactFundamentals>,at:string) {
  if(!mapping.eligible||mapping.status!=='verified'||!mapping.registrant||data.issuer.cik!==mapping.registrant.cik||data.methodologyVersion!==version)throw Error('eligible issuer required');
  await sql`INSERT INTO debro_edgar.issuer_snapshots (cik,methodology_version,issuer,fundamentals,fundamentals_checked_at,fundamentals_built_at,fundamentals_attempted_at,fundamentals_error)
    VALUES (${mapping.registrant.cik},${version},${json(sql,mapping.registrant)},${json(sql,data)},${at}::timestamptz,${at}::timestamptz,${at}::timestamptz,NULL)
    ON CONFLICT (cik,methodology_version) DO UPDATE SET issuer=EXCLUDED.issuer,fundamentals=EXCLUDED.fundamentals,fundamentals_checked_at=EXCLUDED.fundamentals_checked_at,fundamentals_built_at=EXCLUDED.fundamentals_built_at,fundamentals_attempted_at=EXCLUDED.fundamentals_attempted_at,fundamentals_error=NULL`;
}
export async function markFailure(sql:postgres.TransactionSql,mapping:Mapping,kind:'filings'|'fundamentals',reason:string,at:string) {
  if(!mapping.registrant||!['unconfigured','unavailable','rate_limited','timeout','not_found','invalid_response','identity_mismatch','facts_index_lag'].includes(reason))throw Error('Invalid diagnostic');
  await sql`INSERT INTO debro_edgar.issuer_snapshots (cik,methodology_version,issuer) VALUES (${mapping.registrant.cik},${version},${json(sql,mapping.registrant)}) ON CONFLICT DO NOTHING`;
  if(kind==='filings')await sql`UPDATE debro_edgar.issuer_snapshots SET filings_attempted_at=${at}::timestamptz,filings_error=${reason} WHERE cik=${mapping.registrant.cik} AND methodology_version=${version}`;
  else await sql`UPDATE debro_edgar.issuer_snapshots SET fundamentals_attempted_at=${at}::timestamptz,fundamentals_error=${reason} WHERE cik=${mapping.registrant.cik} AND methodology_version=${version}`;
}
export async function clearFailure(sql:postgres.TransactionSql,cik:string,kind:'filings'|'fundamentals',at:string) {
  if(kind==='filings')await sql`UPDATE debro_edgar.issuer_snapshots SET filings_attempted_at=${at}::timestamptz,filings_error=NULL WHERE cik=${cik} AND methodology_version=${version}`;
  else await sql`UPDATE debro_edgar.issuer_snapshots SET fundamentals_attempted_at=${at}::timestamptz,fundamentals_error=NULL WHERE cik=${cik} AND methodology_version=${version}`;
}
export async function writeProgress(sql:postgres.TransactionSql,id:string,state:'pending'|'complete'|'partial'|'failed',reason:string|null,at:string,retryAfter:string|null) {
  await sql`INSERT INTO debro_edgar.ingestion_progress (cik,state,reason,attempted_at,retry_after) VALUES (${id},${state},${reason},${at}::timestamptz,${retryAfter}::timestamptz)
    ON CONFLICT (cik) DO UPDATE SET state=EXCLUDED.state,reason=EXCLUDED.reason,attempted_at=EXCLUDED.attempted_at,retry_after=EXCLUDED.retry_after`;
}
