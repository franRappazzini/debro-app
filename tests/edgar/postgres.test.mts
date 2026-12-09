import {test} from 'node:test';import assert from 'node:assert/strict';import {readFile} from 'node:fs/promises';import postgres from 'postgres';
import {compactFundamentals} from '../../lib/edgar/snapshots/compact.mts';import {buildFundamentals} from '../../lib/edgar/fundamentals/engine.mts';
import {withEdgarCoordinator} from '../../lib/edgar/snapshots/coordinator.mts';import {ingestBatch} from '../../lib/edgar/snapshots/ingest.mts';import {loadSnapshot} from '../../lib/edgar/snapshots/store.mts';import {readSnapshot} from '../../lib/edgar/snapshots/read.mts';import {verifiedAssets} from '../../lib/market-data/verified-assets.mts';
const socket=process.env.DEBRO_TEST_POSTGRES_SOCKET;
const database=process.env.DEBRO_TEST_POSTGRES_DATABASE??'debro_edgar_fixture';
test('disposable Postgres: bounded resume, independent last-good data and cross-worker coordination',{skip:!socket},async()=>{
 const sql=postgres({host:socket!,port:5432,database,username:'debro_fixture',max:2,prepare:false}),other=postgres({host:socket!,port:5432,database,username:'debro_fixture',max:2,prepare:false});
 try{
  const fixtures=Object.fromEntries(await Promise.all(['aapl','nvda'].map(async t=>[t,JSON.parse(await readFile(new URL(`../fixtures/edgar/normalization/${t}.json`,import.meta.url),'utf8'))])));
  const ref=JSON.parse(await readFile(new URL('../fixtures/edgar/reference-2026-12-08.json',import.meta.url),'utf8'));
  const reg={fields:['cik','name','ticker','exchange'],data:ref.registry.filter((r:{ticker:string})=>['AAPL','NVDA'].includes(r.ticker)).map((r:{cik:string;name:string;ticker:string;exchange:string})=>[Number(r.cik),r.name,r.ticker,r.exchange])};
  let calls:string[]=[],factsFail=false,subFail=false,clock=Date.now();
  const fetcher:typeof fetch=async(input)=>{const url=String(input);calls.push(url);if(url.includes('company_tickers_exchange'))return Response.json(reg);const entry=url.includes('0000320193')?fixtures.aapl:fixtures.nvda;if(url.includes('/submissions/')){if(subFail)return new Response('',{status:503});const s=entry.submissions;return Response.json({...s,filings:{recent:s.recent,files:s.files}});}if(factsFail)return new Response('',{status:503});return Response.json(entry.facts);};
  const options={fetcher,now:()=>clock,sleep:async(ms:number)=>{clock+=ms;},random:()=>0};
  const assets=['aaplx','nvdax'].map(id=>verifiedAssets.find(a=>a.assetId===id)!);const securities=assets.map(a=>({assetId:a.assetId,issuerId:'xstocks-ecosystem',underlyingSymbol:a.underlyingSymbol,underlyingIsin:a.underlyingIsin,classification:a.classification,exchange:'NASDAQ'}));
  const run=()=>withEdgarCoordinator(sql,'Example contact@example.org',(tx,client)=>ingestBatch(tx,client,securities,{limit:1,now:new Date(),env:{}}),options);
  const first=await run();assert.equal(first.status,'ok');assert.deepEqual(first.processed,['0000320193']);assert.equal(first.counts?.populated,1);assert.equal(first.counts?.pending,1);
  const firstRow=await loadSnapshot(sql,'aaplx');assert.ok(firstRow);const firstRead=readSnapshot(assets[0],firstRow);assert.equal(firstRead.status,'available');assert.ok('fundamentals' in firstRead && firstRead.fundamentals?.data);
  await sql`UPDATE debro_edgar.provider_control SET next_allowed_at='-infinity',cooldown_until='-infinity'`;
  const second=await run();assert.equal(second.status,'ok');assert.deepEqual(second.processed,['0001045810']);assert.equal(second.counts?.populated,2);
  assert.equal((await loadSnapshot(sql,'nvdax'))?.cik,'0001045810');
  await sql`INSERT INTO debro_edgar.issuer_snapshots (cik,methodology_version,issuer,fundamentals,fundamentals_checked_at,fundamentals_built_at,fundamentals_attempted_at) SELECT cik,'0.9.0',issuer,fundamentals,fundamentals_checked_at,fundamentals_built_at,fundamentals_attempted_at FROM debro_edgar.issuer_snapshots WHERE cik='0000320193' AND methodology_version='1.1.0'`;
  await sql`UPDATE debro_edgar.issuer_snapshots SET fundamentals=NULL WHERE cik='0000320193' AND methodology_version='1.1.0'`;
  const old=await loadSnapshot(sql,'aaplx');assert.ok(old);const oldRead=readSnapshot(assets[0],old);assert.equal(oldRead.status,'stale');assert.ok('fundamentals' in oldRead && oldRead.fundamentals?.reason==='methodology_version_changed');
  await sql`UPDATE debro_edgar.issuer_snapshots SET fundamentals=(SELECT fundamentals FROM debro_edgar.issuer_snapshots WHERE cik='0000320193' AND methodology_version='0.9.0') WHERE cik='0000320193' AND methodology_version='1.1.0'`;
  assert.equal(readSnapshot({...assets[0],mint:'changed'},firstRow).status,'unavailable');
  const corrupt=readSnapshot(assets[0],{...firstRow,fundamentals:{issuer:{cik:'0000000001'}}});assert.equal(corrupt.status,'unavailable');assert.ok('filings' in corrupt && corrupt.filings?.status==='available');
  // Synthetic two-security, one-registrant case: the CIK is deliberately fictional for ABBV.
  const extra=verifiedAssets.find(a=>a.assetId==='abbvx')!;let sharedFactsCalls=0;
  const sharedFetcher:typeof fetch=async input=>{const url=String(input);if(url.includes('company_tickers_exchange'))return Response.json({fields:['cik','name','ticker','exchange'],data:[[320193,'Synthetic','AAPL','Nasdaq'],[320193,'Synthetic','ABBV','NYSE']]});if(url.includes('/submissions/')){const s=fixtures.aapl.submissions;return Response.json({...s,tickers:['AAPL','ABBV'],exchanges:['Nasdaq','NYSE'],filings:{recent:s.recent,files:s.files}});}sharedFactsCalls++;return Response.json(fixtures.aapl.facts);};
  await sql`UPDATE debro_edgar.provider_control SET next_allowed_at='-infinity',cooldown_until='-infinity'`;
  await sql`UPDATE debro_edgar.ingestion_progress SET retry_after=NULL WHERE cik='0000320193'`;
  const sharedSecurities=[securities[0],{assetId:extra.assetId,issuerId:'xstocks-ecosystem',underlyingSymbol:extra.underlyingSymbol,underlyingIsin:extra.underlyingIsin,classification:extra.classification,exchange:'NYSE'}];
  const shared=await withEdgarCoordinator(sql,'Example contact@example.org',(tx,client)=>ingestBatch(tx,client,sharedSecurities,{limit:1,now:new Date(),env:{}}),{...options,fetcher:sharedFetcher});assert.equal(shared.status,'ok');assert.equal(shared.distinctCandidates,1);assert.equal(sharedFactsCalls,0);const sharedRow=await loadSnapshot(sql,'abbvx');assert.equal(sharedRow?.cik,'0000320193');assert.equal(sharedRow?.eligible,true);assert.equal(readSnapshot(extra,sharedRow).status,'available');

  await sql`UPDATE debro_edgar.provider_control SET next_allowed_at='-infinity',cooldown_until='-infinity'`;
  await sql`UPDATE debro_edgar.ingestion_progress SET retry_after=NULL WHERE cik='0000320193'`;
  await sql`UPDATE debro_edgar.issuer_snapshots SET fundamentals_checked_at=now()-interval '25 hours',fundamentals_attempted_at=now(),fundamentals_error='timeout' WHERE cik='0000320193'`;
  factsFail=true;clock=Date.now();calls=[];const failed=await run();assert.equal(failed.status,'ok');assert.deepEqual(failed.processed,['0000320193']);assert.ok(calls.some(c=>c.includes('companyfacts')));
  const after=await loadSnapshot(sql,'aaplx');assert.ok(after);assert.deepEqual(after.fundamentals,firstRow.fundamentals);const result=readSnapshot(assets[0],after);assert.equal(result.status,'stale');assert.ok('filings' in result && result.filings.status==='available');
  await sql`UPDATE debro_edgar.provider_control SET next_allowed_at='-infinity',cooldown_until='-infinity'`;
  await sql`UPDATE debro_edgar.ingestion_progress SET retry_after=NULL WHERE cik='0000320193'`;
  await sql`UPDATE debro_edgar.issuer_snapshots SET fundamentals_checked_at=now(),fundamentals_error=NULL WHERE cik='0000320193'`;
  factsFail=false;subFail=true;clock=Date.now();await run();const subFailure=await loadSnapshot(sql,'aaplx');assert.ok(subFailure);const subRead=readSnapshot(assets[0],subFailure);assert.equal(subRead.status,'available');assert.ok('filings' in subRead && subRead.filings.status==='stale');
  await sql`UPDATE debro_edgar.provider_control SET next_allowed_at='-infinity',cooldown_until='-infinity'`;
  await sql`UPDATE debro_edgar.ingestion_progress SET retry_after=NULL WHERE cik IN ('0000320193','0001045810')`;
  await sql`UPDATE debro_edgar.issuer_snapshots SET fundamentals_checked_at=now()-interval '25 hours',fundamentals_attempted_at=now(),fundamentals_error='timeout' WHERE cik IN ('0000320193','0001045810')`;
  subFail=false;factsFail=false;clock=Date.now();
  const partial=await withEdgarCoordinator(sql,'Example contact@example.org',(tx,client)=>ingestBatch(tx,client,securities,{limit:2,now:new Date(),env:{},buildSnapshot:(mapping,facts,submissions,asOf,at)=>{if(facts.cik==='0000320193')throw Error('synthetic invalid snapshot');return compactFundamentals(buildFundamentals({mapping,facts,submissions,asOf,fetchedAt:at}));}}),options);
  assert.equal(partial.status,'ok');assert.deepEqual(partial.processed,['0000320193','0001045810']);const afterPartial=await loadSnapshot(sql,'aaplx');assert.deepEqual(afterPartial?.fundamentals,firstRow.fundamentals);const [nvdaProgress]=await sql<{state:string}[]>`SELECT state FROM debro_edgar.ingestion_progress WHERE cik='0001045810'`;assert.equal(nvdaProgress.state,'complete');
  await sql`UPDATE debro_edgar.provider_control SET next_allowed_at='-infinity',cooldown_until='-infinity'`;
  let release!:()=>void,ready!:()=>void;const held=new Promise<void>(r=>{release=r;}),started=new Promise<void>(r=>{ready=r;});
  const firstJob=withEdgarCoordinator(sql,'Example contact@example.org',async()=>{ready();await held;return true;},options);await started;
  await assert.rejects(withEdgarCoordinator(other,'Example contact@example.org',async()=>true,options),/edgar_ingestion_busy/);release();await firstJob;
  await sql`UPDATE debro_edgar.provider_control SET next_allowed_at='-infinity',cooldown_until='-infinity'`;
  const limited=await withEdgarCoordinator(sql,'Example contact@example.org',async(_tx,client)=>client.registry(),{...options,now:Date.now,fetcher:async()=>new Response('',{status:429,headers:{'retry-after':'120'}})});assert.equal(limited.ok,false);
  await assert.rejects(withEdgarCoordinator(other,'Example contact@example.org',async()=>true,options),/edgar_cooldown/);
  await sql`UPDATE debro_edgar.provider_control SET next_allowed_at='-infinity',cooldown_until='-infinity'`;
  await withEdgarCoordinator(sql,'Example contact@example.org',async(_tx,client)=>client.registry(),{...options,now:Date.now,fetcher:async()=>new Response('',{status:429,headers:{'retry-after':'999999999999999999999999999999999999999999999999'}})});
  const [guard]=await sql<{finite:boolean}[]>`SELECT isfinite(cooldown_until) AS finite FROM debro_edgar.provider_control WHERE id=true`;assert.equal(guard.finite,false);

  // A persisted successor snapshot cannot make the predecessor security readable,
  // and ingestion must not remap it merely because the ticker is reused.
  await sql`UPDATE debro_edgar.provider_control SET next_allowed_at='-infinity',cooldown_until='-infinity'`;
  const xom=verifiedAssets.find(a=>a.assetId==='xomx')!;
  const xomSecurity={assetId:xom.assetId,issuerId:'xstocks-ecosystem',underlyingSymbol:xom.underlyingSymbol,underlyingIsin:xom.underlyingIsin,classification:xom.classification,exchange:'NYSE'};
  const storedSecurity={...xomSecurity,mint:xom.mint};
  await sql`INSERT INTO debro_edgar.security_mapping (asset_id,security,status,cik,eligible,evidence,checked_at) VALUES (${xom.assetId},${sql.json(storedSecurity)},'verified','0002115436',true,${sql.json({registrant:{cik:'0002115436'},profile:'operating'})},now())`;
  await sql`INSERT INTO debro_edgar.issuer_snapshots (cik,methodology_version,issuer,filings,filings_checked_at) VALUES ('0002115436','1.0.0',${sql.json({cik:'0002115436'})},${sql.json([{form:'10-K'}])},now())`;
  const xomStored=await loadSnapshot(sql,'xomx');assert.ok(xomStored);assert.equal(readSnapshot(xom,xomStored).reason,'security_identity_unverified');
  let xomCalls=0;
  const xomFetcher:typeof fetch=async input=>{xomCalls++;return String(input).includes('company_tickers_exchange')?Response.json({fields:['cik','name','ticker','exchange'],data:[[2115436,'Successor','XOM','NYSE']]}):new Response('',{status:500});};
  const quarantine=await withEdgarCoordinator(sql,'Example contact@example.org',(tx,client)=>ingestBatch(tx,client,[xomSecurity],{limit:1,now:new Date(),env:{}}),{...options,fetcher:xomFetcher});
  assert.equal(quarantine.distinctCandidates,0);assert.equal(xomCalls,1);assert.equal(quarantine.coverage?.[0].state,'unavailable');
  const quarantined=await loadSnapshot(sql,'xomx');assert.equal(quarantined?.status,'unavailable');assert.equal(quarantined?.cik,null);assert.equal(readSnapshot(xom,quarantined).reason,'security_identity_unverified');

  // A registry that re-maps a security to a different CIK must stop serving the old issuer.
  await sql`UPDATE debro_edgar.provider_control SET next_allowed_at='-infinity',cooldown_until='-infinity'`;
  const remapFetcher:typeof fetch=async input=>String(input).includes('company_tickers_exchange')?Response.json({fields:['cik','name','ticker','exchange'],data:[[9,'Other','AAPL','Nasdaq']]}):new Response('',{status:503});
  const remapped=await withEdgarCoordinator(sql,'Example contact@example.org',(tx,client)=>ingestBatch(tx,client,[securities[0]],{limit:1,now:new Date(),env:{}}),{...options,fetcher:remapFetcher,now:Date.now});
  assert.equal(remapped.status,'ok');
  const remapRow=await loadSnapshot(sql,'aaplx');assert.ok(remapRow);assert.notEqual(remapRow.cik,'0000320193');assert.notEqual(readSnapshot(assets[0],remapRow).status,'available');

  // The old specialized "complete" checkpoint must be selected once for the
  // new methodology even if its old retry time has not elapsed.
  await sql`UPDATE debro_edgar.provider_control SET next_allowed_at='-infinity',cooldown_until='-infinity'`;
  const open=verifiedAssets.find(a=>a.assetId==='openx')!;
  const openSecurity={assetId:open.assetId,issuerId:'xstocks-ecosystem',underlyingSymbol:open.underlyingSymbol,underlyingIsin:open.underlyingIsin,classification:open.classification,exchange:'NASDAQ'};
  const actual=JSON.parse(await readFile(new URL('../fixtures/edgar/normalization/open.json',import.meta.url),'utf8'));
  const openCik=actual.submissions.cik;
  await sql`INSERT INTO debro_edgar.security_mapping (asset_id,security,status,cik,eligible,evidence,checked_at) VALUES (${open.assetId},${sql.json({...openSecurity,mint:open.mint})},'verified',${openCik},false,${sql.json({registrant:{cik:openCik},profile:'specialized'})},now())`;
  await sql`INSERT INTO debro_edgar.ingestion_progress (cik,state,retry_after) VALUES (${openCik},'complete',now()+interval '6 hours')`;
  let factsCalls=0;const openFetcher:typeof fetch=async input=>{const u=String(input);if(u.includes('company_tickers_exchange'))return Response.json({fields:['cik','name','ticker','exchange'],data:[[Number(openCik),actual.submissions.name,'OPEN','NASDAQ']]});if(u.includes('/submissions/')){const s=actual.submissions;return Response.json({...s,filings:{recent:s.recent,files:s.files}});}factsCalls++;return Response.json(actual.facts);};
  const openRun=()=>withEdgarCoordinator(sql,'Example contact@example.org',(tx,client)=>ingestBatch(tx,client,[openSecurity],{limit:1,now:new Date(),env:{}}),{...options,fetcher:openFetcher,now:Date.now});
  const backfill=await openRun();assert.deepEqual(backfill.processed,[openCik]);assert.equal(factsCalls,1);assert.equal(backfill.counts?.populated,1);assert.equal(backfill.coverage?.[0].metricCount,26);
  const openRow=await loadSnapshot(sql,open.assetId);assert.ok(openRow);const openRead=readSnapshot(open,openRow);assert.equal(openRead.status,'available');assert.ok('fundamentals' in openRead && openRead.fundamentals?.data);
  await sql`UPDATE debro_edgar.provider_control SET next_allowed_at='-infinity',cooldown_until='-infinity'`;
  const repeat=await openRun();assert.deepEqual(repeat.processed,[]);assert.equal(factsCalls,1);

 }finally{await sql.end();await other.end();}
});
