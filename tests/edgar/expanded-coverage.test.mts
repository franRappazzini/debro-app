import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {resolve, type Security} from '../../lib/edgar/identity.mts';
import {buildFundamentals} from '../../lib/edgar/fundamentals/engine.mts';
import {compactFundamentals} from '../../lib/edgar/snapshots/compact.mts';
const inventory=JSON.parse(await readFile(new URL('../../docs/evidence/edgar/catalog-2026-12-08.json',import.meta.url),'utf8'));
const cases=[['coin','coinx',7181325000],['open','openx',4371000000],['jpm','jpmx',182447000000],['unh','unhx',447567000000],['mstr','mstrx',477233000],['ambr','ambrx',32806000]] as const;
for (const [fixture,assetId,revenue] of cases) test(`${assetId} verified SEC facts preserve statement and ratio operands`,async()=>{
 const x=JSON.parse(await readFile(new URL(`../fixtures/edgar/normalization/${fixture}.json`,import.meta.url),'utf8'));
 const item=inventory.mappings?.find((m:{security:{assetId:string}})=>m.security.assetId===assetId) ?? Object.values(inventory).flat().find((m:unknown)=>(m as {security?:{assetId:string}})?.security?.assetId===assetId);
 assert.ok(item,assetId);const sec=item.security;const rows=[{cik:x.submissions.cik,name:x.submissions.name,ticker:sec.underlyingSymbol,exchange:sec.exchange}];
 const mapping=resolve(sec,rows,x.submissions,x.facts);assert.equal(mapping.status,'verified');assert.equal(mapping.eligible,true);
 const r=buildFundamentals({mapping,facts:x.facts,submissions:x.submissions,asOf:'2026-12-09',fetchedAt:'2026-12-09T00:00:00Z'});
 const point=r.annual.revenue.find(p=>p.value===revenue);assert.ok(point);assert.equal(point.status,'reported');assert.ok(point.sources[0].observation.accn);
 if(assetId==='openx'){const p=r.annual.grossMargin.find(p=>p.period.end==='2025-12-31')!;assert.ok(Math.abs(p.value!-350/4371*100)<1e-10);assert.deepEqual(p.inputs.map(x=>x.value),[350000000,4371000000]);const c=compactFundamentals(r);assert.ok(c.nodes.some(n=>n.id==='grossMargin'&&n.value===p.value&&n.inputs.length===2));}
 if(assetId==='ambrx') assert.equal(point.sources[0].observation.form,'20-F');
});
test('CleanSpark generic zero is not mistaken for mining total revenue',async()=>{
 const x=JSON.parse(await readFile(new URL('../fixtures/edgar/normalization/clsk.json',import.meta.url),'utf8'));const m={security:{assetId:'clskx',issuerId:'fixture',underlyingSymbol:'CLSK',underlyingIsin:null,exchange:'NASDAQ',classification:'stock'},status:'verified' as const,eligible:true,reason:'fixture',registrant:{cik:x.facts.cik,name:x.facts.entityName,entityType:'operating',fiscalYearEnd:'0930'}};
 const r=buildFundamentals({mapping:m,facts:x.facts,submissions:x.submissions,asOf:'2026-12-09',fetchedAt:'2026-12-09T00:00:00Z'});
 const revenue=r.annual.revenue.find(p=>p.period.end==='2026-09-30')!;assert.equal(revenue.value,null);assert.match(revenue.formula,/corroboration/);assert.equal(r.annual.assets.find(p=>p.period.end==='2026-09-30')?.value,5249898000);
});
test('MSTR and STRC require independently verified ticker and exchange identities',async()=>{
 const x=JSON.parse(await readFile(new URL('../fixtures/edgar/normalization/mstr.json',import.meta.url),'utf8'));
 for (const assetId of ['mstrx','strcx']) {
  const item=Object.values(inventory).flat().find((m:unknown)=>(m as {security?:{assetId:string}})?.security?.assetId===assetId) as {security:Security};
  const s=item.security;
  const row={cik:x.submissions.cik,name:x.submissions.name,ticker:s.underlyingSymbol,exchange:s.exchange};
  assert.equal(resolve(s,[row],x.submissions,x.facts).status,'verified');
  assert.notEqual(resolve({...s,exchange:'NYSE'},[row],x.submissions,x.facts).status,'verified');
 }
});
