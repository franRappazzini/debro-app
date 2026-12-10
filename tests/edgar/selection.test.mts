import {test} from 'node:test';
import assert from 'node:assert/strict';
import {latestRefreshSlot,filingEvidence,laggingFilings,prioritizeRegistrants} from '../../lib/edgar/snapshots/selection.mts';
import {defaultFreshness,freshnessConfig} from '../../lib/edgar/snapshots/read.mts';
import {runtimeDatabaseGuard} from '../../lib/edgar/snapshots/config.mts';
import type {Filing} from '../../lib/edgar/snapshots/filings.mts';

const filing=(form:string,accession:string,filingDate='2026-01-01'):Filing=>({form,filingDate,reportDate:null,accession,documentUrl:`https://www.sec.gov/Archives/edgar/data/1/${accession.replaceAll('-','')}/a.htm`});

test('refresh slots are the latest Monday or Thursday 04:00 UTC',()=>{
  const slot=(iso:string)=>latestRefreshSlot(new Date(iso));
  assert.deepEqual(slot('2026-12-07T03:59:59Z'),{slot:new Date('2026-12-03T04:00:00Z'),mode:'incremental'});
  assert.deepEqual(slot('2026-12-07T04:00:00Z'),{slot:new Date('2026-12-07T04:00:00Z'),mode:'full'});
  assert.deepEqual(slot('2026-12-08T12:00:00Z'),{slot:new Date('2026-12-07T04:00:00Z'),mode:'full'});
  assert.deepEqual(slot('2026-12-10T03:59:59Z'),{slot:new Date('2026-12-07T04:00:00Z'),mode:'full'});
  assert.deepEqual(slot('2026-12-10T04:00:00Z'),{slot:new Date('2026-12-10T04:00:00Z'),mode:'incremental'});
  assert.deepEqual(slot('2026-12-13T23:00:00Z'),{slot:new Date('2026-12-10T04:00:00Z'),mode:'incremental'});
});

test('durable evidence covers only primary financial filings',()=>{
  const evidence=filingEvidence([filing('10-K','b'),filing('8-K','c'),filing('10-Q','a'),filing('10-Q/A','d')]);
  assert.equal(evidence,'10-K:b|10-Q/A:d|10-Q:a');
  const facts={cik:'0000000001',entityName:'Example',facts:{'us-gaap':{Revenue:{label:'',description:'',units:{USD:[{val:1,end:'2026-01-01',accn:'known',filed:'2026-01-10'}]}}}}};
  assert.deepEqual(laggingFilings(facts,[filing('10-K','known'),filing('10-Q','older','2026-01-05'),filing('10-Q','future','2026-02-01')],'1.1.0:10-K:known').map(f=>f.accession),['future']);
  assert.deepEqual(laggingFilings({cik:'0000000001',entityName:'Example',facts:{}},[filing('10-K','unindexed')],null),[]);
});

test('fair ordering favors never attempted, then unresolved, then oldest checks',()=>{
  const states=new Map<string,{state:string|null;attemptedAt:string|null}|undefined>([
    ['c',{state:'complete',attemptedAt:'2026-12-01T00:00:00Z'}],
    ['b',{state:'partial',attemptedAt:'2026-12-05T00:00:00Z'}],
    ['a',{state:'complete',attemptedAt:'2026-11-01T00:00:00Z'}],
    ['d',undefined],
  ]);
  assert.deepEqual(prioritizeRegistrants(['a','b','c','d'],states),['d','b','a','c']);
});

test('display freshness defaults and validated overrides',()=>{
  assert.deepEqual(defaultFreshness,{mappingMs:30*86400000,fundamentalsMs:8*86400000,filingsMs:96*3600000});
  assert.deepEqual(freshnessConfig({}),defaultFreshness);
  assert.equal(freshnessConfig({SEC_EDGAR_FILINGS_FRESH_MS:'7200000'}).filingsMs,7200000);
  assert.equal(freshnessConfig({SEC_EDGAR_FILINGS_FRESH_MS:'1'}).filingsMs,defaultFreshness.filingsMs);
  assert.equal(freshnessConfig({SEC_EDGAR_FACTS_FRESH_MS:'999999999999'}).fundamentalsMs,defaultFreshness.fundamentalsMs);
});

test('unattended refresh refuses the provider owner role and optional pins',()=>{
  assert.deepEqual(runtimeDatabaseGuard({database:'debro',role:'debro_runtime'},{}),{ok:true});
  assert.deepEqual(runtimeDatabaseGuard({database:'debro',role:'neondb_owner'},{}),{ok:false,reason:'owner_role_not_allowed'});
  assert.deepEqual(runtimeDatabaseGuard({database:'debro',role:'debro_runtime'},{SEC_EDGAR_EXPECTED_DATABASE:'other'}),{ok:false,reason:'unexpected_database'});
  assert.deepEqual(runtimeDatabaseGuard({database:'debro',role:'debro_runtime'},{SEC_EDGAR_EXPECTED_ROLE:'other'}),{ok:false,reason:'unexpected_role'});
  assert.deepEqual(runtimeDatabaseGuard({database:'debro',role:'debro_runtime'},{SEC_EDGAR_EXPECTED_DATABASE:'debro',SEC_EDGAR_EXPECTED_ROLE:'debro_runtime'}),{ok:true});
});
