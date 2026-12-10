import postgres from 'postgres';
import {edgarDatabaseUrl} from '../lib/edgar/snapshots/config.mts';
import {withEdgarCoordinator} from '../lib/edgar/snapshots/coordinator.mts';
import {currentSecurities} from '../lib/edgar/snapshots/catalog.mts';
import {ingestBatch} from '../lib/edgar/snapshots/ingest.mts';
import type {ProcessMode} from '../lib/edgar/snapshots/process.mts';
const url=edgarDatabaseUrl(process.env);
if(!url)throw Error('EDGAR coordinator database unavailable');
const args=process.argv.slice(2);
const size=args[0]&&/^[1-3]$/.test(args[0])?args.shift()!:'3';
if(args[0]&&/^[1-3]$/.test(args[0]))throw Error('Batch size must be 1–3');
let target:string|undefined,mode:ProcessMode='incremental',modeSet=false;
for(const arg of args) {
  if(/^--assets=[a-z0-9.]+(?:,[a-z0-9.]+){0,2}$/.test(arg)&&!target)target=arg.slice('--assets='.length);
  else if(/^--mode=(?:full|incremental)$/.test(arg)&&!modeSet){mode=arg.slice('--mode='.length) as ProcessMode;modeSet=true;}
  else throw Error('Use --assets=id[,id] with at most three catalog asset IDs and/or --mode=full|incremental');
}
const targets=target?.split(',');if(targets && new Set(targets).size!==targets.length)throw Error('Duplicate asset ID');
const sql=postgres(url,{max:2,connect_timeout:6,idle_timeout:20,prepare:false});
try {
  const result=await withEdgarCoordinator(sql,process.env.SEC_EDGAR_USER_AGENT,async(tx,client)=>{const catalog=await currentSecurities();const selected=targets?catalog.filter(s=>targets.includes(s.assetId)):catalog;if(targets && selected.length!==targets.length)throw Error('Unknown catalog asset');return ingestBatch(tx,client,selected,{limit:Number(size),now:new Date(),env:process.env,mode});});
  const [control]=await sql<{retry_at:Date|null;indefinite:boolean}[]>`SELECT CASE WHEN isfinite(GREATEST(next_allowed_at,cooldown_until)) THEN GREATEST(next_allowed_at,cooldown_until) ELSE NULL END AS retry_at,NOT isfinite(GREATEST(next_allowed_at,cooldown_until)) AS indefinite FROM debro_edgar.provider_control WHERE id=true`;
  console.log(JSON.stringify({...result,nextSafeRun:control?.indefinite?'indefinite':control?.retry_at?.toISOString()??null},null,2));
} catch(error) {
  if(error instanceof Error && error.message==='edgar_cooldown') {const [control]=await sql<{retry_at:Date|null;indefinite:boolean}[]>`SELECT CASE WHEN isfinite(GREATEST(next_allowed_at,cooldown_until)) THEN GREATEST(next_allowed_at,cooldown_until) ELSE NULL END AS retry_at,NOT isfinite(GREATEST(next_allowed_at,cooldown_until)) AS indefinite FROM debro_edgar.provider_control WHERE id=true`;console.log(JSON.stringify({status:'deferred',nextSafeRun:control?.indefinite?'indefinite':control?.retry_at?.toISOString()??null}));}
  else {console.error(error instanceof Error && error.message==='edgar_ingestion_busy'?'EDGAR ingestion is already running':'EDGAR ingestion unavailable');process.exitCode=1;}
} finally {await sql.end();}
