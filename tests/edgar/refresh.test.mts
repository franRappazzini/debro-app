import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import postgres from 'postgres';
import {withEdgarPass,withEdgarCoordinator} from '../../lib/edgar/snapshots/coordinator.mts';
import {runRefreshPass,type RefreshRequest} from '../../lib/edgar/snapshots/refresh.mts';
import {loadSnapshot} from '../../lib/edgar/snapshots/store.mts';
import {readSnapshot} from '../../lib/edgar/snapshots/read.mts';
import {verifiedAssets} from '../../lib/market-data/verified-assets.mts';
import type {Security} from '../../lib/edgar/identity.mts';

const socket=process.env.DEBRO_TEST_POSTGRES_SOCKET;
const database=process.env.DEBRO_TEST_POSTGRES_DATABASE??'debro_edgar_refresh_fixture';
const connect=()=>postgres({host:socket!,port:5432,database,username:'debro_fixture',max:2,prepare:false});
const load=async(name:string)=>JSON.parse(await readFile(new URL(`../fixtures/edgar/normalization/${name}.json`,import.meta.url),'utf8'));
const fixtures={aapl:await load('aapl'),nvda:await load('nvda'),msft:await load('msft')};
const asset=(id:string)=>verifiedAssets.find(a=>a.assetId===id)!;
const security=(id:string,exchange='NASDAQ'):Security=>{const a=asset(id);return {assetId:a.assetId,issuerId:'xstocks-ecosystem',underlyingSymbol:a.underlyingSymbol,underlyingIsin:a.underlyingIsin,classification:a.classification,exchange};};
const countCik=(calls:string[],id:string,part:'submissions'|'companyfacts')=>calls.filter(call=>call.includes(`CIK${id}.json`)&&(part==='submissions'?call.includes('/submissions/'):call.includes('/companyfacts/'))).length;
const submissionsCalls=(calls:string[])=>calls.filter(call=>call.includes('/submissions/')).length;
const factsCalls=(calls:string[])=>calls.filter(call=>call.includes('/companyfacts/')).length;

type SourceSubmissions={[key:string]:unknown;cik:string;name:string;tickers:string[];exchanges:string[];recent:Record<string,unknown[]>};
type Company={submissions:SourceSubmissions;facts:Record<string,unknown>};
type RegistryRow={cik:string;name:string;ticker:string;exchange:string};
function harness(entries:Record<string,Company>,registryRows?:RegistryRow[]) {
  const companies=new Map(Object.entries(entries));
  const calls:string[]=[],failures=new Map<string,{remaining:number;status:number}>();
  let clock=Date.parse('2026-12-07T04:00:00Z'),gate:Promise<void>|null=null,entered:(()=>void)|null=null;
  const fetcher:typeof fetch=async input=>{
    const url=String(input);calls.push(url);
    if(url.includes('company_tickers_exchange')) {
      const rows:unknown[]=registryRows??[...companies].map(([cik,company])=>[Number(cik),company.submissions.name,company.submissions.tickers[0],company.submissions.exchanges[0]]);
      return Response.json({fields:['cik','name','ticker','exchange'],data:rows.map(row=>Array.isArray(row)?row:[Number((row as RegistryRow).cik),(row as RegistryRow).name,(row as RegistryRow).ticker,(row as RegistryRow).exchange])});
    }
    const id=/CIK(\d{10})\.json/.exec(url)?.[1];
    if(!id)return new Response('',{status:404});
    const key=`${id}:${url.includes('/submissions/')?'submissions':'facts'}`,failure=failures.get(key);
    if(failure&&failure.remaining>0){failure.remaining--;return new Response('',{status:failure.status});}
    const company=companies.get(id);
    if(!company)return new Response('',{status:404});
    if(url.includes('/submissions/')) {
      if(gate){entered?.();await gate;}
      const s=company.submissions;return Response.json({...s,filings:{recent:s.recent,files:s.files}});
    }
    if(url.includes('/companyfacts/'))return Response.json(company.facts);
    return new Response('',{status:404});
  };
  return {fetcher,calls,companies,fail:(key:string,count=1,status=503)=>failures.set(key,{remaining:count,status}),setClock:(iso:string)=>{clock=Date.parse(iso);},get clock(){return clock;},now:()=>clock,sleep:async(ms:number)=>{clock+=ms;},hold:(promise:Promise<void>,signal:()=>void)=>{gate=promise;entered=signal;},release:()=>{gate=null;}};
}
function addFiling(company:Company,form:string,accession:string,filingDate:string,reportDate='') {
  const recent=company.submissions.recent;
  company.submissions={...company.submissions,recent:{...recent,accessionNumber:[accession,...recent.accessionNumber],filingDate:[filingDate,...recent.filingDate],reportDate:[reportDate,...recent.reportDate],form:[form,...recent.form],primaryDocument:['a.htm',...recent.primaryDocument]}};
}
function deferred() {let resolve!:()=>void;const promise=new Promise<void>(r=>{resolve=r;});return {promise,resolve};}
async function reset(sql:postgres.Sql) {
  await sql`TRUNCATE debro_edgar.refresh_passes,debro_edgar.ingestion_progress,debro_edgar.issuer_snapshots,debro_edgar.security_mapping`;
  await sql`UPDATE debro_edgar.provider_control SET next_allowed_at='-infinity',cooldown_until='-infinity'`;
}
async function run(sql:postgres.Sql,h:ReturnType<typeof harness>,securities:Security[],extra:Partial<RefreshRequest>={}) {
  await sql`UPDATE debro_edgar.provider_control SET next_allowed_at='-infinity',cooldown_until='-infinity'`;
  return withEdgarPass(sql,'Example contact@example.org',context=>runRefreshPass(context,{securities,now:new Date(h.clock),env:{},...extra}),{fetcher:h.fetcher,now:h.now,sleep:h.sleep,random:()=>0});
}

test('Monday full pass, repeated job and Thursday no-change incremental with stale retry TTL',{skip:!socket},async()=>{
  const sql=connect();
  try {
    await reset(sql);
    const h=harness({'0000320193':{...fixtures.aapl},'0001045810':{...fixtures.nvda},'0000789019':{...fixtures.msft}});
    const securities=[security('aaplx'),security('nvdax'),security('msftx')];
    h.setClock('2026-12-07T04:00:00Z');
    const monday=await run(sql,h,securities);
    assert.equal(monday.status,'complete');assert.equal(monday.mode,'full');assert.equal(monday.requestedMode,'full');
    assert.equal(monday.registrants.workSet,3);assert.equal(monday.registrants.processed,3);assert.equal(monday.registrants.updated,3);assert.equal(monday.registrants.checked,3);
    assert.equal(monday.secCalls,7);
    for(const id of ['0000320193','0001045810','0000789019']){assert.equal(countCik(h.calls,id,'submissions'),1);assert.equal(countCik(h.calls,id,'companyfacts'),1);}
    const callsAfterMonday=h.calls.length;
    const repeat=await run(sql,h,securities);
    assert.equal(repeat.status,'complete');assert.equal(repeat.alreadyComplete,true);assert.equal(repeat.secCalls,0);assert.equal(h.calls.length,callsAfterMonday);

    // A TTL-derived retry time in the future must not suppress the Thursday cadence.
    await sql`UPDATE debro_edgar.ingestion_progress SET retry_after=now()+interval '30 days'`;
    h.setClock('2026-12-10T04:00:00Z');
    const thursday=await run(sql,h,securities);
    assert.equal(thursday.status,'complete');assert.equal(thursday.mode,'incremental');assert.equal(thursday.registrants.processed,3);assert.equal(thursday.registrants.unchanged,3);assert.equal(thursday.registrants.updated,0);
    assert.equal(thursday.secCalls,4);
    for(const id of ['0000320193','0001045810','0000789019']){assert.equal(countCik(h.calls,id,'submissions'),2);assert.equal(countCik(h.calls,id,'companyfacts'),1);}
    const row=await loadSnapshot(sql,'aaplx');assert.ok(row);assert.equal(readSnapshot(asset('aaplx'),row,Date.parse('2026-12-10T05:00:00Z')).status,'available');
  } finally {await sql.end();}
});

test('changed filing refreshes facts; failed facts keep last-good and retry; index lag is bounded',{skip:!socket},async()=>{
  const sql=connect();
  try {
    await reset(sql);
    const h=harness({'0000320193':{...fixtures.aapl},'0001045810':{...fixtures.nvda}});
    const securities=[security('aaplx'),security('nvdax')];
    h.setClock('2026-12-07T04:00:00Z');
    assert.equal((await run(sql,h,securities)).status,'complete');

    addFiling(h.companies.get('0000320193')!,'10-Q','0000320193-26-999001','2026-01-05','2025-12-31');
    h.setClock('2026-12-10T04:00:00Z');
    const changed=await run(sql,h,securities);
    assert.equal(changed.status,'complete');assert.equal(changed.registrants.updated,1);
    assert.equal(countCik(h.calls,'0000320193','companyfacts'),2);assert.equal(countCik(h.calls,'0001045810','companyfacts'),1);

    // A saved filing whose facts fetch fails must not lose the pending refresh.
    const before=await loadSnapshot(sql,'nvdax');assert.ok(before);
    addFiling(h.companies.get('0001045810')!,'10-Q','0001045810-26-999002','2026-01-06','2025-12-31');
    h.fail('0001045810:facts',1,403);
    h.setClock('2026-12-14T04:00:00Z');
    const failed=await run(sql,h,securities);
    assert.ok(['deferred','incomplete'].includes(failed.status),JSON.stringify({status:failed.status,reason:failed.reason,registrants:failed.registrants}));
    const after=await loadSnapshot(sql,'nvdax');assert.ok(after);assert.deepEqual(after.fundamentals,before.fundamentals);
    const staleRead=readSnapshot(asset('nvdax'),after,Date.parse('2026-12-14T04:05:00Z'));assert.equal(staleRead.status,'stale');assert.ok('fundamentals' in staleRead&&staleRead.fundamentals?.reason==='refresh_failed');
    const submissionsBefore=countCik(h.calls,'0001045810','submissions'),factsBefore=countCik(h.calls,'0001045810','companyfacts');
    h.setClock('2026-12-14T04:25:00Z');
    const retried=await run(sql,h,securities);
    assert.equal(retried.status,'complete');
    assert.equal(countCik(h.calls,'0001045810','companyfacts'),factsBefore+1);
    assert.equal(countCik(h.calls,'0001045810','submissions'),submissionsBefore+1);
    const recovered=await loadSnapshot(sql,'nvdax');assert.ok(recovered);assert.notDeepEqual(recovered.fundamentals,before.fundamentals);

    // Facts index lag: keep pending, then accept after the bounded attempts.
    addFiling(h.companies.get('0000320193')!,'10-K','0000320193-26-999003','2026-12-20','2026-12-19');
    h.setClock('2026-12-21T04:00:00Z');
    const lagged=await run(sql,h,securities,{maxAttemptsPerRegistrant:2});
    assert.ok(['deferred','incomplete'].includes(lagged.status));
    const [pending]=await sql<{state:string;reason:string;facts_evidence:string|null}[]>`SELECT state,reason,facts_evidence FROM debro_edgar.ingestion_progress WHERE cik='0000320193'`;
    assert.equal(pending.state,'partial');assert.equal(pending.reason,'facts_index_lag');
    const evidenceBefore=pending.facts_evidence;
    h.setClock('2026-12-21T11:00:00Z');
    const accepted=await run(sql,h,securities,{maxAttemptsPerRegistrant:2});
    assert.equal(accepted.status,'complete');
    const [settled]=await sql<{state:string;reason:string;facts_evidence:string|null}[]>`SELECT state,reason,facts_evidence FROM debro_edgar.ingestion_progress WHERE cik='0000320193'`;
    assert.equal(settled.state,'complete');assert.equal(settled.reason,'facts_index_lag');assert.notEqual(settled.facts_evidence,evidenceBefore);
  } finally {await sql.end();}
});

test('bounded pass resumes its fixed work set and a new catalog asset waits for the next pass',{skip:!socket},async()=>{
  const sql=connect();
  try {
    await reset(sql);
    const h=harness({'0000320193':{...fixtures.aapl},'0001045810':{...fixtures.nvda},'0000789019':{...fixtures.msft}});
    h.setClock('2026-12-07T04:00:00Z');
    const first=await run(sql,h,[security('aaplx'),security('nvdax')],{maxRegistrants:1,maxBatches:1,batchSize:1});
    assert.equal(first.status,'incomplete');assert.equal(first.reason,'budget_exhausted');assert.equal(first.registrants.processed,1);assert.equal(first.registrants.remaining,1);
    const second=await run(sql,h,[security('aaplx'),security('nvdax'),security('msftx')],{maxRegistrants:1,maxBatches:1,batchSize:1});
    assert.equal(second.status,'complete');assert.equal(second.resumed,true);assert.equal(second.registrants.workSet,2);assert.equal(second.registrants.processed,2);assert.equal(second.registrants.remaining,0);
    assert.equal(countCik(h.calls,'0000320193','submissions'),1);assert.equal(countCik(h.calls,'0001045810','submissions'),1);assert.equal(countCik(h.calls,'0000789019','submissions'),0);
    h.setClock('2026-12-10T04:00:00Z');
    const thursday=await run(sql,h,[security('aaplx'),security('nvdax'),security('msftx')]);
    assert.equal(thursday.status,'complete');assert.equal(thursday.registrants.workSet,3);
    assert.equal(countCik(h.calls,'0000789019','companyfacts'),1);assert.equal(countCik(h.calls,'0000320193','companyfacts'),1);
  } finally {await sql.end();}
});

test('a missed weekly reconciliation is caught up by the next incremental invocation',{skip:!socket},async()=>{
  const sql=connect();
  try {
    await reset(sql);
    const h=harness({'0000320193':{...fixtures.aapl},'0001045810':{...fixtures.nvda}});
    h.setClock('2026-12-10T04:00:00Z');
    const caught=await run(sql,h,[security('aaplx'),security('nvdax')],{mode:'incremental'});
    assert.equal(caught.status,'complete');assert.equal(caught.requestedMode,'incremental');assert.equal(caught.mode,'full');assert.equal(caught.reason,'weekly_catch_up');
    assert.equal(factsCalls(h.calls),2);
  } finally {await sql.end();}
});

test('share classes share one registrant fetch while identity quarantine stays fail-closed',{skip:!socket},async()=>{
  const sql=connect();
  try {
    await reset(sql);
    const aapl={...fixtures.aapl};
    aapl.submissions={...aapl.submissions,tickers:['AAPL','ABBV'],exchanges:['Nasdaq','NYSE']};
    const h=harness({'0000320193':aapl},[{cik:'0000320193',name:'Apple Inc.',ticker:'AAPL',exchange:'Nasdaq'},{cik:'0000320193',name:'Apple Inc.',ticker:'ABBV',exchange:'NYSE'}]);
    const xom=asset('xomx'),storedSecurity={assetId:xom.assetId,mint:xom.mint,underlyingSymbol:xom.underlyingSymbol,underlyingIsin:xom.underlyingIsin,classification:xom.classification,exchange:'NYSE'};
    await sql`INSERT INTO debro_edgar.security_mapping (asset_id,security,status,cik,eligible,evidence,checked_at) VALUES (${xom.assetId},${sql.json(storedSecurity)},'verified','0002115436',true,${sql.json({registrant:{cik:'0002115436'},profile:'operating'})},now())`;
    await sql`INSERT INTO debro_edgar.issuer_snapshots (cik,methodology_version,issuer,fundamentals,fundamentals_checked_at) VALUES ('0002115436','1.1.0',${sql.json({cik:'0002115436'})},${sql.json({issuer:{cik:'0002115436'}})},now())`;
    h.setClock('2026-12-07T04:00:00Z');
    const pass=await run(sql,h,[security('aaplx'),security('abbvx','NYSE'),security('xomx','NYSE')]);
    assert.equal(pass.status,'complete');assert.equal(pass.registrants.workSet,1);
    assert.equal(submissionsCalls(h.calls),1);assert.equal(factsCalls(h.calls),1);
    const aaplRow=await loadSnapshot(sql,'aaplx'),abbvRow=await loadSnapshot(sql,'abbvx');
    assert.equal(aaplRow?.cik,'0000320193');assert.equal(abbvRow?.cik,'0000320193');
    assert.equal(readSnapshot(asset('abbvx'),abbvRow).status,'available');
    const xomRow=await loadSnapshot(sql,'xomx');assert.equal(readSnapshot(xom,xomRow).reason,'security_identity_unverified');
  } finally {await sql.end();}
});

test('provider cooldown defers the pass and the session lock excludes a second worker',{skip:!socket},async()=>{
  const sql=connect(),other=connect();
  try {
    await reset(sql);
    const h=harness({'0000320193':{...fixtures.aapl}});
    h.fail('0000320193:submissions',1,403);
    h.setClock(new Date().toISOString());
    const cooling=await run(sql,h,[security('aaplx')]);
    assert.equal(cooling.status,'deferred');assert.equal(cooling.reason,'provider_cooldown');assert.ok(cooling.nextSafeRun);
    const [pass]=await sql<{status:string}[]>`SELECT status FROM debro_edgar.refresh_passes ORDER BY slot DESC LIMIT 1`;
    assert.equal(pass.status,'deferred');

    await reset(sql);
    const h2=harness({'0000320193':{...fixtures.aapl}});
    h2.setClock('2026-12-07T04:00:00Z');
    const gate=deferred(),entered=deferred();
    h2.hold(gate.promise,()=>entered.resolve());
    await sql`UPDATE debro_edgar.provider_control SET next_allowed_at='-infinity',cooldown_until='-infinity'`;
    const running=withEdgarPass(sql,'Example contact@example.org',context=>runRefreshPass(context,{securities:[security('aaplx')],now:new Date(h2.clock),env:{},maxRegistrants:1}),{fetcher:h2.fetcher,now:h2.now,sleep:h2.sleep,random:()=>0});
    await entered.promise;
    await assert.rejects(withEdgarPass(other,'Example contact@example.org',async()=>true),/edgar_ingestion_busy/);
    await assert.rejects(withEdgarCoordinator(other,'Example contact@example.org',async()=>true),/edgar_ingestion_busy/);
    h2.release();gate.resolve();
    assert.equal((await running).status,'complete');
  } finally {await sql.end();await other.end();}
});
