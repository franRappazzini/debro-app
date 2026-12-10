import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import postgres from 'postgres';
import {withEdgarPass,withEdgarCoordinator} from '../../lib/edgar/snapshots/coordinator.mts';
import {runRefreshPass,type RefreshRequest} from '../../lib/edgar/snapshots/refresh.mts';
import {ingestBatch} from '../../lib/edgar/snapshots/ingest.mts';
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
function indexFiling(company:Company,accession:string,filed:string) {
  const gaap=(company.facts as {facts:Record<string,Record<string,{units:{USD?:unknown[]}}>>}).facts['us-gaap'];
  const concept=gaap.Revenue??Object.values(gaap)[0];
  concept.units.USD=[...(concept.units.USD??[]),{start:'2026-01-01',end:'2026-12-19',val:1,fy:2026,fp:'FY',form:'10-K',filed,accn:accession}];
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

    // Facts index lag: preserve pending evidence and last-good data, including
    // after retry exhaustion. Only an actually indexed filing advances evidence.
    addFiling(h.companies.get('0000320193')!,'10-K','0000320193-26-999003','2026-12-20','2026-12-19');
    const aaplBefore=await loadSnapshot(sql,'aaplx');assert.ok(aaplBefore);
    h.setClock('2026-12-21T04:00:00Z');
    const lagged=await run(sql,h,securities,{maxAttemptsPerRegistrant:2});
    assert.ok(['deferred','incomplete'].includes(lagged.status));
    const [pending]=await sql<{state:string;reason:string;facts_evidence:string|null}[]>`SELECT state,reason,facts_evidence FROM debro_edgar.ingestion_progress WHERE cik='0000320193'`;
    assert.equal(pending.state,'partial');assert.equal(pending.reason,'facts_index_lag');
    const evidenceBefore=pending.facts_evidence;
    const laggedRow=await loadSnapshot(sql,'aaplx');assert.ok(laggedRow);
    assert.deepEqual(laggedRow.fundamentals,aaplBefore.fundamentals);
    const laggedRead=readSnapshot(asset('aaplx'),laggedRow,Date.parse('2026-12-21T04:05:00Z'));
    assert.equal(laggedRead.status,'stale');assert.ok('fundamentals' in laggedRead&&laggedRead.fundamentals?.reason==='refresh_failed');
    h.setClock('2026-12-21T11:00:00Z');
    const exhausted=await run(sql,h,securities,{maxAttemptsPerRegistrant:2});
    assert.notEqual(exhausted.status,'complete');
    const [stillPending]=await sql<{state:string;reason:string;facts_evidence:string|null;facts_attempts:number}[]>`SELECT state,reason,facts_evidence,facts_attempts FROM debro_edgar.ingestion_progress WHERE cik='0000320193'`;
    assert.equal(stillPending.state,'partial');assert.equal(stillPending.reason,'facts_index_lag');assert.equal(stillPending.facts_evidence,evidenceBefore);assert.ok(stillPending.facts_attempts>=2);
    const afterExhaustion=await loadSnapshot(sql,'aaplx');assert.ok(afterExhaustion);assert.deepEqual(afterExhaustion.fundamentals,aaplBefore.fundamentals);
    // Once SEC indexes the filing, the preserved pending evidence is retried and
    // the pass reconciles normally.
    indexFiling(h.companies.get('0000320193')!,'0000320193-26-999003','2026-12-20');
    h.setClock('2026-12-26T04:00:00Z');
    const accepted=await run(sql,h,securities);
    assert.equal(accepted.status,'complete');
    const [settled]=await sql<{state:string;reason:string|null;facts_evidence:string|null}[]>`SELECT state,reason,facts_evidence FROM debro_edgar.ingestion_progress WHERE cik='0000320193'`;
    assert.equal(settled.state,'complete');assert.equal(settled.reason,null);assert.notEqual(settled.facts_evidence,evidenceBefore);
    const recoveredLag=await loadSnapshot(sql,'aaplx');assert.ok(recoveredLag);assert.notDeepEqual(recoveredLag.fundamentals,aaplBefore.fundamentals);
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

test('bounded invocations complete one scheduled pass within the same slot',{skip:!socket},async()=>{
  const sql=connect();
  try{
    await reset(sql);
    const h=harness({'0000320193':{...fixtures.aapl},'0001045810':{...fixtures.nvda},'0000789019':{...fixtures.msft}});
    const securities=[security('aaplx'),security('nvdax'),security('msftx')];
    const bounds={maxRegistrants:1,maxBatches:1,batchSize:1};
    h.setClock('2026-12-07T04:00:00Z');
    const first=await run(sql,h,securities,bounds);
    assert.equal(first.status,'incomplete');assert.equal(first.registrants.remaining,2);
    const second=await run(sql,h,securities,bounds);
    assert.equal(second.status,'incomplete');assert.equal(second.resumed,true);assert.equal(second.registrants.remaining,1);
    const third=await run(sql,h,securities,bounds);
    assert.equal(third.status,'complete');assert.equal(third.resumed,true);assert.equal(third.registrants.remaining,0);
    const passes=await sql<{slot:Date;status:string}[]>`SELECT slot,status FROM debro_edgar.refresh_passes`;
    assert.equal(passes.length,1);assert.equal(passes[0].status,'complete');assert.equal(new Date(passes[0].slot).toISOString(),'2026-12-07T04:00:00.000Z');
    for(const id of ['0000320193','0001045810','0000789019'])assert.equal(countCik(h.calls,id,'submissions'),1);
  } finally {await sql.end();}
});

test('an unfinished pass is superseded by the next slot and a missed Monday reconciles on Thursday',{skip:!socket},async()=>{
  const sql=connect();
  try{
    await reset(sql);
    const h=harness({'0000320193':{...fixtures.aapl},'0001045810':{...fixtures.nvda}});
    const securities=[security('aaplx'),security('nvdax')];
    const bounds={maxRegistrants:1,maxBatches:1,batchSize:1};
    h.setClock('2026-12-07T04:00:00Z');
    const monday=await run(sql,h,securities,bounds);
    assert.equal(monday.status,'incomplete');
    h.setClock('2026-12-10T04:00:00Z');
    const thursday=await run(sql,h,securities,{mode:'incremental',...bounds});
    assert.equal(thursday.mode,'full');assert.equal(thursday.resumed,false);
    const [thursdayPass]=await sql<{summary:{reason:string|null}}[]>`SELECT summary FROM debro_edgar.refresh_passes WHERE slot='2026-12-10T04:00:00Z'`;
    assert.equal(thursdayPass.summary.reason,'weekly_catch_up');
    let rows=await sql<{slot:Date;status:string;reason:string|null;mode:string}[]>`SELECT slot,status,reason,mode FROM debro_edgar.refresh_passes ORDER BY slot`;
    assert.equal(rows.length,2);
    assert.equal(rows[0].status,'incomplete');assert.equal(rows[0].reason,'superseded');
    assert.equal(new Date(rows[1].slot).toISOString(),'2026-12-10T04:00:00.000Z');
    // The incomplete Thursday pass is not carried into the following Monday.
    h.setClock('2026-12-14T04:00:00Z');
    const nextMonday=await run(sql,h,securities,bounds);
    assert.equal(nextMonday.mode,'full');assert.equal(nextMonday.resumed,false);
    rows=await sql<{slot:Date;status:string;reason:string|null;mode:string}[]>`SELECT slot,status,reason,mode FROM debro_edgar.refresh_passes ORDER BY slot`;
    assert.equal(rows.length,3);
    assert.equal(rows[1].status,'incomplete');assert.equal(rows[1].reason,'superseded');
    assert.equal(new Date(rows[2].slot).toISOString(),'2026-12-14T04:00:00.000Z');
  } finally {await sql.end();}
});

test('retry-exhausted registrants stay deferred and never mark the pass reconciled',{skip:!socket},async()=>{
  const sql=connect();
  try{
    await reset(sql);
    const h=harness({'0000320193':{...fixtures.aapl}});
    h.fail('0000320193:submissions',1,403);
    h.setClock('2026-12-07T04:00:00Z');
    const failed=await run(sql,h,[security('aaplx')],{maxAttemptsPerRegistrant:1});
    assert.equal(failed.status,'deferred');
    const [pass]=await sql<{status:string;remaining:unknown[];summary:{registrants:{deferred:number;remaining:number;updated:number}};reason:string|null}[]>`SELECT status,remaining,summary,reason FROM debro_edgar.refresh_passes ORDER BY slot DESC LIMIT 1`;
    assert.equal(pass.status,'deferred');assert.equal(pass.remaining.length,1);
    assert.ok(pass.summary.registrants.deferred>=1);assert.equal(pass.summary.registrants.remaining,1);assert.equal(pass.summary.registrants.updated,0);
    h.setClock('2026-12-07T04:15:00Z');
    const recovered=await run(sql,h,[security('aaplx')],{maxAttemptsPerRegistrant:1});
    assert.equal(recovered.status,'complete');assert.equal(recovered.resumed,true);
    const [done]=await sql<{status:string;remaining:unknown[]}[]>`SELECT status,remaining FROM debro_edgar.refresh_passes ORDER BY slot DESC LIMIT 1`;
    assert.equal(done.status,'complete');assert.equal(done.remaining.length,0);
  } finally {await sql.end();}
});

test('persisted failure backoff gates a fresh pass and resumed attempts, not display TTL',{skip:!socket},async()=>{
  const sql=connect();
  try{
    await reset(sql);
    const h=harness({'0000320193':{...fixtures.aapl}});
    h.setClock('2026-12-07T04:00:00Z');
    const retryAt=new Date(h.clock+3600000).toISOString();
    await sql`INSERT INTO debro_edgar.ingestion_progress (cik,state,retry_after) VALUES ('0000320193','failed',${retryAt}::timestamptz)`;
    const first=await run(sql,h,[security('aaplx')]);
    assert.equal(first.status,'deferred');assert.equal(first.reason,'retry_backoff');assert.equal(first.nextSafeRun,retryAt);
    assert.equal(submissionsCalls(h.calls),0);
    h.setClock('2026-12-07T04:30:00Z');
    const resumed=await run(sql,h,[security('aaplx')]);
    assert.equal(resumed.status,'deferred');assert.equal(resumed.resumed,true);assert.equal(submissionsCalls(h.calls),0);
    h.setClock('2026-12-07T05:30:00Z');
    const after=await run(sql,h,[security('aaplx')]);
    assert.equal(after.status,'complete');assert.equal(submissionsCalls(h.calls),1);
  } finally {await sql.end();}
});

test('a missing snapshot is rebuilt even when durable filing evidence matches',{skip:!socket},async()=>{
  const sql=connect();
  try{
    await reset(sql);
    const h=harness({'0000320193':{...fixtures.aapl}});
    const securities=[security('aaplx')];
    h.setClock('2026-12-07T04:00:00Z');
    assert.equal((await run(sql,h,securities)).status,'complete');
    await sql`DELETE FROM debro_edgar.issuer_snapshots WHERE cik='0000320193'`;
    h.setClock('2026-12-10T04:00:00Z');
    const rebuilt=await run(sql,h,securities);
    assert.equal(rebuilt.status,'complete');assert.equal(rebuilt.mode,'incremental');
    assert.equal(countCik(h.calls,'0000320193','companyfacts'),2);
    const row=await loadSnapshot(sql,'aaplx');assert.ok(row);assert.equal(readSnapshot(asset('aaplx'),row,Date.parse('2026-12-10T05:00:00Z')).status,'available');
  } finally {await sql.end();}
});

test('a catalog identity change joins the active pass without re-fetching the old CIK',{skip:!socket},async()=>{
  const sql=connect();
  try{
    await reset(sql);
    const registryRows:RegistryRow[]=[
      {cik:'0000320193',name:'Apple Inc.',ticker:'AAPL',exchange:'Nasdaq'},
      {cik:'0001045810',name:'NVIDIA Corp.',ticker:'NVDA',exchange:'Nasdaq'}
    ];
    const h=harness({'0000320193':{...fixtures.aapl},'0001045810':{...fixtures.nvda}},registryRows);
    const securities=[security('aaplx'),security('nvdax')];
    const bounds={maxRegistrants:1,maxBatches:1,batchSize:1};
    h.setClock('2026-12-07T04:00:00Z');
    assert.equal((await run(sql,h,securities,bounds)).status,'incomplete');
    const changed='0000000009';
    h.companies.set(changed,{submissions:{...fixtures.aapl.submissions,cik:changed},facts:{...fixtures.aapl.facts,cik:changed}});
    registryRows[0]={cik:changed,name:'Apple Reorganized',ticker:'AAPL',exchange:'Nasdaq'};
    assert.equal((await run(sql,h,securities,bounds)).status,'incomplete');
    assert.equal((await run(sql,h,securities,bounds)).status,'complete');
    assert.equal(countCik(h.calls,changed,'submissions'),1);
    assert.equal(countCik(h.calls,'0000320193','submissions'),1);
    const [mapping]=await sql<{cik:string}[]>`SELECT cik FROM debro_edgar.security_mapping WHERE asset_id='aaplx'`;
    assert.equal(mapping.cik,changed);
  } finally {await sql.end();}
});

test('explicit targeted refresh stays on the selected assets and rebuilds a missing snapshot',{skip:!socket},async()=>{
  const sql=connect();
  try{
    await reset(sql);
    const h=harness({'0000320193':{...fixtures.aapl},'0001045810':{...fixtures.nvda}});
    const securities=[security('aaplx'),security('nvdax')];
    h.setClock('2026-12-07T04:00:00Z');
    await assert.rejects(run(sql,h,securities,{assets:['missing']}),/Unknown catalog asset/);
    const targeted=await run(sql,h,securities,{assets:['aaplx']});
    assert.equal(targeted.status,'complete');
    assert.equal(countCik(h.calls,'0000320193','submissions'),1);assert.equal(countCik(h.calls,'0000320193','companyfacts'),1);
    assert.equal(countCik(h.calls,'0001045810','submissions'),0);assert.equal(countCik(h.calls,'0001045810','companyfacts'),0);
    const [passes]=await sql<{count:number}[]>`SELECT count(*)::int AS count FROM debro_edgar.refresh_passes`;assert.equal(passes.count,0);
    await sql`DELETE FROM debro_edgar.issuer_snapshots WHERE cik='0000320193'`;
    const rebuilt=await run(sql,h,securities,{assets:['aaplx'],mode:'incremental'});
    assert.equal(rebuilt.status,'complete');
    assert.equal(countCik(h.calls,'0000320193','companyfacts'),2);
    assert.ok(await loadSnapshot(sql,'aaplx'));
  } finally {await sql.end();}
});

test('the manual ingestion path still handles a missing snapshot under a future retry TTL',{skip:!socket},async()=>{
  const sql=connect();
  try{
    await reset(sql);
    const h=harness({'0000320193':{...fixtures.aapl}});
    const securities=[security('aaplx')];
    h.setClock('2026-12-07T04:00:00Z');
    assert.equal((await run(sql,h,securities)).status,'complete');
    await sql`DELETE FROM debro_edgar.issuer_snapshots WHERE cik='0000320193'`;
    await sql`UPDATE debro_edgar.ingestion_progress SET retry_after=now()+interval '30 days' WHERE cik='0000320193'`;
    await sql`UPDATE debro_edgar.provider_control SET next_allowed_at='-infinity',cooldown_until='-infinity'`;
    const result=await withEdgarCoordinator(sql,'Example contact@example.org',(tx,client)=>ingestBatch(tx,client,securities,{limit:1,now:new Date(h.clock),env:{}}),{fetcher:h.fetcher,now:h.now,sleep:h.sleep,random:()=>0});
    assert.equal(result.status,'ok');assert.deepEqual(result.processed,['0000320193']);
    assert.equal(countCik(h.calls,'0000320193','companyfacts'),2);
    assert.ok(await loadSnapshot(sql,'aaplx'));
  } finally {await sql.end();}
});

test('a terminal unsupported checkpoint is not retried as failure backoff',{skip:!socket},async()=>{
  const sql=connect();
  try{
    await reset(sql);
    const unsupported={...fixtures.aapl,facts:{cik:'0000320193',entityName:'Apple Inc.',facts:{}}};
    const h=harness({'0000320193':unsupported});
    const securities=[security('aaplx')];
    h.setClock('2026-12-07T04:00:00Z');
    const monday=await run(sql,h,securities);
    assert.equal(monday.status,'complete');
    const [afterMonday]=await sql<{state:string;reason:string;retry_after:Date|null}[]>`SELECT state,reason,retry_after FROM debro_edgar.ingestion_progress WHERE cik='0000320193'`;
    assert.equal(afterMonday.state,'partial');assert.equal(afterMonday.reason,'no_supported_facts');assert.ok(afterMonday.retry_after);
    const factsBefore=factsCalls(h.calls);
    h.setClock('2026-12-10T04:00:00Z');
    const thursday=await run(sql,h,securities);
    assert.equal(thursday.status,'complete');
    assert.equal(submissionsCalls(h.calls),2);
    assert.equal(factsCalls(h.calls),factsBefore);
  } finally {await sql.end();}
});

test('scheduled refresh reuses the catalog identity preflight and preserves transient gaps',{skip:!socket},async()=>{
  const sql=connect();
  try{
    await reset(sql);
    const registryRows:RegistryRow[]=[{cik:'0000320193',name:'Apple Inc.',ticker:'AAPL',exchange:'Nasdaq'}];
    const h=harness({'0000320193':{...fixtures.aapl}},registryRows);
    const securities=[security('aaplx')];
    h.setClock('2026-12-07T04:00:00Z');
    assert.equal((await run(sql,h,securities)).status,'complete');
    let [mapping]=await sql<{status:string;cik:string|null}[]>`SELECT status,cik FROM debro_edgar.security_mapping WHERE asset_id='aaplx'`;
    assert.equal(mapping.status,'verified');assert.equal(mapping.cik,'0000320193');

    // A transient registry gap keeps the unchanged verified mapping.
    registryRows.splice(0,registryRows.length);
    h.setClock('2026-12-10T04:00:00Z');
    assert.equal((await run(sql,h,securities)).status,'complete');
    [mapping]=await sql<{status:string;cik:string|null}[]>`SELECT status,cik FROM debro_edgar.security_mapping WHERE asset_id='aaplx'`;
    assert.equal(mapping.status,'verified');assert.equal(mapping.cik,'0000320193');

    // A changed CIK is persisted and the old registrant is not fetched again.
    const changed='0000000009';
    h.companies.set(changed,{submissions:{...fixtures.aapl.submissions,cik:changed},facts:{...fixtures.aapl.facts,cik:changed}});
    registryRows.push({cik:changed,name:'Apple Reorganized',ticker:'AAPL',exchange:'Nasdaq'});
    h.setClock('2026-12-14T04:00:00Z');
    assert.equal((await run(sql,h,securities)).status,'complete');
    [mapping]=await sql<{status:string;cik:string|null}[]>`SELECT status,cik FROM debro_edgar.security_mapping WHERE asset_id='aaplx'`;
    assert.equal(mapping.cik,changed);
    assert.equal(countCik(h.calls,'0000320193','submissions'),1);
    assert.equal(countCik(h.calls,changed,'submissions'),1);

    // Ambiguity is fail-closed and covers an asset that no longer has a group.
    registryRows.push({cik:'0000000010',name:'Other Apple',ticker:'AAPL',exchange:'Nasdaq'});
    h.setClock('2026-12-17T04:00:00Z');
    const ambiguous=await run(sql,h,securities);
    assert.equal(ambiguous.status,'complete');
    [mapping]=await sql<{status:string;cik:string|null}[]>`SELECT status,cik FROM debro_edgar.security_mapping WHERE asset_id='aaplx'`;
    assert.equal(mapping.status,'ambiguous');assert.equal(mapping.cik,null);
    const [pass]=await sql<{summary:{registrants:{workSet:number}}}[]>`SELECT summary FROM debro_edgar.refresh_passes WHERE slot='2026-12-17T04:00:00Z'`;
    assert.equal(pass.summary.registrants.workSet,0);
  } finally {await sql.end();}
});

test('explicit manual modes re-open a completed slot while scheduled runs stay idempotent',{skip:!socket},async()=>{
  const sql=connect();
  try{
    await reset(sql);
    const h=harness({'0000320193':{...fixtures.aapl}});
    const securities=[security('aaplx')];
    h.setClock('2026-12-07T04:00:00Z');
    assert.equal((await run(sql,h,securities)).status,'complete');
    const scheduledCalls=h.calls.length;
    const repeat=await run(sql,h,securities);
    assert.equal(repeat.alreadyComplete,true);assert.equal(repeat.secCalls,0);assert.equal(h.calls.length,scheduledCalls);

    const factsAfterScheduled=factsCalls(h.calls),submissionsAfterScheduled=submissionsCalls(h.calls);
    const manualFull=await run(sql,h,securities,{mode:'full'});
    assert.equal(manualFull.status,'complete');assert.equal(manualFull.alreadyComplete,false);assert.equal(manualFull.resumed,true);
    assert.equal(factsCalls(h.calls),factsAfterScheduled+1);
    const afterFull=await run(sql,h,securities);
    assert.equal(afterFull.alreadyComplete,true);assert.equal(afterFull.secCalls,0);

    const factsAfterFull=factsCalls(h.calls);
    const manualIncremental=await run(sql,h,securities,{mode:'incremental'});
    assert.equal(manualIncremental.status,'complete');assert.equal(manualIncremental.resumed,true);
    assert.equal(submissionsCalls(h.calls),submissionsAfterScheduled+2);
    assert.equal(factsCalls(h.calls),factsAfterFull);
    const [pass]=await sql<{mode:string;requested_mode:string;status:string}[]>`SELECT mode,requested_mode,status FROM debro_edgar.refresh_passes ORDER BY slot DESC LIMIT 1`;
    assert.equal(pass.mode,'incremental');assert.equal(pass.requested_mode,'incremental');assert.equal(pass.status,'complete');
    const finalRepeat=await run(sql,h,securities);
    assert.equal(finalRepeat.alreadyComplete,true);assert.equal(finalRepeat.secCalls,0);
  } finally {await sql.end();}
});

test('targeted refresh honors failure backoff and explicit registrant bounds',{skip:!socket},async()=>{
  const sql=connect();
  try{
    await reset(sql);
    const h=harness({'0000320193':{...fixtures.aapl},'0001045810':{...fixtures.nvda}});
    const securities=[security('aaplx'),security('nvdax')];
    h.setClock('2026-12-07T04:00:00Z');
    const bounded=await run(sql,h,securities,{assets:['aaplx','nvdax'],maxRegistrants:1,batchSize:3,maxBatches:5});
    assert.equal(bounded.status,'incomplete');assert.equal(bounded.registrants.processed,1);assert.equal(bounded.registrants.remaining,1);
    assert.equal(submissionsCalls(h.calls),1);

    const retryAt=new Date(h.clock+3600000).toISOString();
    await sql`INSERT INTO debro_edgar.ingestion_progress (cik,state,retry_after) VALUES ('0001045810','failed',${retryAt}::timestamptz) ON CONFLICT (cik) DO UPDATE SET state=EXCLUDED.state,retry_after=EXCLUDED.retry_after`;
    const backedOff=await run(sql,h,securities,{assets:['aaplx','nvdax'],maxRegistrants:1,batchSize:1,maxBatches:1});
    assert.equal(backedOff.status,'deferred');assert.equal(backedOff.nextSafeRun,retryAt);assert.equal(backedOff.registrants.processed,1);assert.equal(backedOff.registrants.remaining,1);
    assert.equal(countCik(h.calls,'0001045810','submissions'),0);

    h.setClock('2026-12-07T06:00:00Z');
    const recovered=await run(sql,h,securities,{assets:['aaplx','nvdax'],maxRegistrants:2,batchSize:1,maxBatches:3});
    assert.equal(recovered.status,'complete');assert.equal(recovered.registrants.remaining,0);
    assert.equal(countCik(h.calls,'0001045810','submissions'),1);
  } finally {await sql.end();}
});

test('runtime role keeps least-privilege EDGAR grants',{skip:!socket},async()=>{
  const sql=connect();
  try{
    const [role]=await sql<{present:boolean}[]>`SELECT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='debro_canary_runtime') AS present`;
    if(!role.present)return;
    const [control]=await sql<{select:boolean;insert:boolean;update:boolean;delete:boolean}[]>`SELECT has_table_privilege('debro_canary_runtime','debro_edgar.provider_control','SELECT') AS select,
      has_table_privilege('debro_canary_runtime','debro_edgar.provider_control','INSERT') AS insert,
      has_table_privilege('debro_canary_runtime','debro_edgar.provider_control','UPDATE') AS update,
      has_table_privilege('debro_canary_runtime','debro_edgar.provider_control','DELETE') AS delete`;
    assert.equal(control.select,true);assert.equal(control.update,true);assert.equal(control.insert,false);assert.equal(control.delete,false);
    for(const table of ['security_mapping','issuer_snapshots','ingestion_progress','refresh_passes']) {
      const [row]=await sql<{select:boolean;insert:boolean;update:boolean;delete:boolean}[]>`SELECT has_table_privilege('debro_canary_runtime',${`debro_edgar.${table}`},'SELECT') AS select,
        has_table_privilege('debro_canary_runtime',${`debro_edgar.${table}`},'INSERT') AS insert,
        has_table_privilege('debro_canary_runtime',${`debro_edgar.${table}`},'UPDATE') AS update,
        has_table_privilege('debro_canary_runtime',${`debro_edgar.${table}`},'DELETE') AS delete`;
      assert.equal(row.select,true,table);assert.equal(row.insert,true,table);assert.equal(row.update,true,table);assert.equal(row.delete,false,table);
    }
  } finally {await sql.end();}
});
