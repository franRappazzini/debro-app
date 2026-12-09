// Bounded EDGAR refresh pass. Never call from a web request: the scheduler
// workflow and its Owner activation are a separate dependent issue.
import postgres from 'postgres';
import {edgarDatabaseUrl,runtimeDatabaseGuard} from '../lib/edgar/snapshots/config.mts';
import {withEdgarPass} from '../lib/edgar/snapshots/coordinator.mts';
import {currentSecurities} from '../lib/edgar/snapshots/catalog.mts';
import {runRefreshPass,type RefreshMode} from '../lib/edgar/snapshots/refresh.mts';

function integer(name:string,value:string|undefined,fallback:number,min:number,max:number) {
  if(value===undefined)return fallback;
  const parsed=Number(value);
  if(!Number.isSafeInteger(parsed)||parsed<min||parsed>max)throw Error(`Invalid ${name}`);
  return parsed;
}
function bound(name:string,value:string|undefined,min:number,max:number) {
  return value===undefined?undefined:integer(name,value,min,min,max);
}
const args=process.argv.slice(2);
const flags=new Map<string,string>();
for(const arg of args) {
  const match=/^--(mode|assets|max-registrants|batch-size|max-batches|max-duration-ms)=(.+)$/.exec(arg);
  if(!match)throw Error('Use --mode=full|incremental, --assets=id[,id], --max-registrants=N, --batch-size=N, --max-batches=N or --max-duration-ms=N');
  if(flags.has(match[1]))throw Error(`Duplicate --${match[1]}`);
  flags.set(match[1],match[2]);
}
const mode=flags.get('mode');
if(mode!==undefined && mode!=='full' && mode!=='incremental')throw Error('Mode must be full or incremental');
const assetValue=flags.get('assets'),assets=assetValue?.split(',');
if(assets && (!assets.length || assets.length>50 || new Set(assets).size!==assets.length || assets.some(id=>!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(id))))throw Error('Invalid asset IDs');

const url=edgarDatabaseUrl(process.env);
if(!url)throw Error('EDGAR coordinator database unavailable');
const sql=postgres(url,{max:2,connect_timeout:6,idle_timeout:20,prepare:false});
try {
  const [identity]=await sql<{database:string;role:string}[]>`SELECT current_database() AS database,current_user AS role`;
  const guard=runtimeDatabaseGuard(identity,process.env);
  if(!guard.ok){console.log(JSON.stringify({status:'refused',reason:guard.reason}));process.exitCode=1;}
  else {
    const [storage]=await sql<{passes:boolean;evidence:boolean}[]>`SELECT to_regclass('debro_edgar.refresh_passes') IS NOT NULL AS passes,
      EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='debro_edgar' AND table_name='ingestion_progress' AND column_name='facts_evidence') AS evidence`;
    if(!storage?.passes||!storage.evidence){console.log(JSON.stringify({status:'migration_required',reason:'apply db/migrations/0010_edgar_refresh_passes.sql'}));process.exitCode=1;}
    else {
      const securities=await currentSecurities();
      const summary=await withEdgarPass(sql,process.env.SEC_EDGAR_USER_AGENT,context=>runRefreshPass(context,{
        mode:mode as RefreshMode|undefined,
        assets,
        securities,
        now:new Date(),
        env:process.env,
        maxRegistrants:bound('max-registrants',flags.get('max-registrants'),1,500),
        batchSize:bound('batch-size',flags.get('batch-size'),1,10),
        maxBatches:bound('max-batches',flags.get('max-batches'),1,500),
        maxDurationMs:bound('max-duration-ms',flags.get('max-duration-ms'),1000,3600000)
      }));
      console.log(JSON.stringify(summary,null,2));
      if(summary.status==='registry_unavailable')process.exitCode=1;
    }
  }
} catch(error) {
  const message=error instanceof Error?error.message:'unavailable';
  if(message==='edgar_ingestion_busy')console.log(JSON.stringify({status:'busy',reason:'edgar_ingestion_busy'}));
  else if(message==='edgar_cooldown') {
    const [control]=await sql<{retry_at:Date|null;indefinite:boolean}[]>`SELECT CASE WHEN isfinite(GREATEST(next_allowed_at,cooldown_until)) THEN GREATEST(next_allowed_at,cooldown_until) END AS retry_at,NOT isfinite(GREATEST(next_allowed_at,cooldown_until)) AS indefinite FROM debro_edgar.provider_control WHERE id=true`;
    console.log(JSON.stringify({status:'deferred',reason:'provider_cooldown',nextSafeRun:control?.indefinite?'indefinite':control?.retry_at?.toISOString()??null}));
  } else { console.error('EDGAR refresh unavailable'); process.exitCode=1; }
} finally { await sql.end(); }
