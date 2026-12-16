import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { normalize } from '../../lib/edgar/normalization/normalize.mts';
import type { CompanyFacts, Submissions } from '../../lib/edgar/schema.mts';
const id = '0000000001';
const sub: Submissions = { cik:id, name:'Synthetic', entityType:'operating', sic:'1234', fiscalYearEnd:'1231', tickers:['SYN'], exchanges:['NYSE'], files:[], recent:{ form:['10-Q','10-Q','10-Q','10-K'], accessionNumber:['a','b','c','d'], filingDate:['2024-05-01','2024-08-01','2024-11-01','2025-02-01'], reportDate:['2024-03-31','2024-06-30','2024-09-30','2024-12-31'], primaryDocument:['a','b','c','d'] } };
const obs = (val: number, end: string, accn: string, filed: string) => ({val,start:'2024-01-01',end,accn,filed,form:accn==='d'?'10-K':'10-Q'});
const facts: CompanyFacts = {cik:id,entityName:'Synthetic',facts:{'us-gaap':{RevenueFromContractWithCustomerExcludingAssessedTax:{label:'',description:'',units:{USD:[obs(100,'2024-03-31','a','2024-05-01'),obs(100,'2024-03-31','b','2024-08-01'),obs(260,'2024-06-30','b','2024-08-01'),obs(260,'2024-06-30','c','2024-11-01'),obs(480,'2024-09-30','c','2024-11-01'),obs(480,'2024-09-30','d','2025-02-01'),obs(700,'2024-12-31','d','2025-02-01')]}}, EarningsPerShareDiluted:{label:'',description:'',units:{'USD/shares':[obs(5,'2024-12-31','d','2025-02-01')]}}}}};
test('fiscal anchors reconstruct additive quarters with same-filing lineage', () => {
 const n=normalize(facts,sub,'2025-03-01');assert.equal(n.annuals.length,1);assert.equal(n.quarters.length,4);assert.equal(n.ytd.length,4);assert.equal(n.instants.length,4);assert.equal(n.value('revenue',n.ytd[2]).value,480);
 assert.deepEqual(n.quarters.map(p=>n.value('revenue',p).value),[100,null,null,220]);
 const paired=structuredClone(facts); paired.facts['us-gaap'].RevenueFromContractWithCustomerExcludingAssessedTax.units.USD = paired.facts['us-gaap'].RevenueFromContractWithCustomerExcludingAssessedTax.units.USD.filter(o=>!(o.end==='2024-06-30' && o.accn==='c')); const two=normalize(paired,sub,'2025-03-01'); assert.equal(two.value('revenue',two.quarters[1]).value,160);assert.equal(n.value('revenue',n.quarters[3]).status,'derived');
 assert.equal(n.value('dilutedEps',n.quarters[3]).status,'missing');assert.equal(n.value('dilutedEps',n.annuals[0]).status,'reported');
});
test('as-of and unsupported or conflicting sources produce gaps, not guesses', () => {
 const early=normalize(facts,sub,'2024-10-01');assert.equal(early.annuals.length,0);
 const revised=structuredClone(facts);revised.facts['us-gaap'].RevenueFromContractWithCustomerExcludingAssessedTax.units.USD.push(obs(701,'2024-12-31','d','2025-02-01'));
 const n=normalize(revised,sub,'2025-03-01');assert.equal(n.value('revenue',n.annuals[0]).status,'conflicted');
 const reordered=structuredClone(facts);reordered.facts['us-gaap'].RevenueFromContractWithCustomerExcludingAssessedTax.units.USD.reverse();assert.deepEqual(normalize(reordered,sub,'2025-03-01').value('revenue',n.annuals[0]).value,700);
});
test('recent issuer quarterly periods require standalone evidence but preserve instant balances', () => {
 const s=structuredClone(sub);for(const key of Object.keys(s.recent)) s.recent[key]=s.recent[key].slice(0,1);
 const f=structuredClone(facts);const revenue=f.facts['us-gaap'].RevenueFromContractWithCustomerExcludingAssessedTax.units.USD[0];revenue.fp='Q1';
 f.facts['us-gaap'].Assets={label:'',description:'',units:{USD:[{val:0,end:'2024-03-31',accn:'a',filed:'2024-05-01',form:'10-Q'}]}};
 const n=normalize(f,s,'2024-06-01');assert.equal(n.annuals.length,0);assert.equal(n.quarters[0].start,'2024-01-01');assert.equal(n.quarters[0].quarter,1);assert.equal(n.value('assets',n.quarters[0]).value,0);
 revenue.start='2023-12-01';const partial=normalize(f,s,'2024-06-01');assert.equal(partial.quarters[0].start,null);assert.equal(partial.value('revenue',partial.quarters[0]).status,'missing');assert.equal(partial.value('assets',partial.quarters[0]).value,0);
});
test('official reference samples enumerate dated issuer-specific fiscal periods', async () => {
 const expected: Record<string,string>={aapl:'2026-09-26',nvda:'2026-01-25',tsla:'2025-12-31',msft:'2026-06-30',crwd:'2026-01-31'};
 for(const ticker of Object.keys(expected)){const x=JSON.parse(await readFile(new URL(`../fixtures/edgar/normalization/${ticker}.json`,import.meta.url),'utf8'));const n=normalize(x.facts,x.submissions,'2026-12-08');assert.equal(n.annuals.at(-1)?.end,expected[ticker]);assert.ok(n.annuals.length>=5);assert.ok(n.quarters.length>=8);assert.ok(n.quarters.length>8);if(ticker==='crwd') assert.ok(n.value('netIncome',n.annuals.at(-1)!).value! < 0);if(ticker==='nvda') assert.equal(n.value('capexPpe',n.annuals.at(-1)!).status,'missing');}
});

test('zero, unit mismatch, amendments and noncontiguous quarters are explicit', () => {
 assert.throws(()=>normalize(facts,sub,'2025-02-30'));
 const zero=structuredClone(facts);for(const o of zero.facts['us-gaap'].RevenueFromContractWithCustomerExcludingAssessedTax.units.USD) if(o.end==='2024-12-31') o.val=0;
 const normalized=normalize(zero,sub,'2025-03-01');assert.equal(normalized.value('revenue',normalized.annuals[0]).value,0);
 const changedUnit=structuredClone(facts);const revenue=changedUnit.facts['us-gaap'].RevenueFromContractWithCustomerExcludingAssessedTax;revenue.units.EUR=revenue.units.USD;delete revenue.units.USD;
 const noUnits=normalize(changedUnit,sub,'2025-03-01');assert.equal(noUnits.value('revenue',{kind:'annual',start:'2024-01-01',end:'2024-12-31',quarter:null,fiscalYearEnd:'2024-12-31'}).status,'missing');
 const gap=structuredClone(sub); for(const key of Object.keys(gap.recent)) gap.recent[key]=gap.recent[key].filter((_,i)=>i!==1); const incomplete=normalize(facts,gap,'2025-03-01'); assert.equal(incomplete.quarters.length,1);
 const amendment=structuredClone(sub);for(const [k,v] of Object.entries({form:'10-K/A',accessionNumber:'e',filingDate:'2025-03-01',reportDate:'2024-12-31',primaryDocument:'e'})) amendment.recent[k].push(v);
 const amended=structuredClone(facts);amended.facts['us-gaap'].RevenueFromContractWithCustomerExcludingAssessedTax.units.USD.push({...obs(710,'2024-12-31','e','2025-03-01'),form:'10-K/A'});
 const before=normalize(amended,amendment,'2025-02-15'),after=normalize(amended,amendment,'2025-03-02');assert.equal(before.value('revenue',before.annuals[0]).value,700);const selected=after.value('revenue',after.annuals[0]);assert.equal(selected.value,710);assert.equal(selected.status,'reported');assert.ok(selected.history!.some(s=>s.observation.val===700));
});

test('reference annual values match the cited SEC statement contexts', async () => {
 const examples = [
  ['aapl','revenue',478834000000,'FY2026'], ['nvda','revenue',215938000000,'FY2026'],
  ['tsla','revenue',94827000000,'FY2025'], ['msft','revenue',331839000000,'FY2026'],
  ['crwd','netIncome',-162502000,'FY2026'],
 ] as const;
 for(const [ticker,metric,expected,label] of examples) { const x=JSON.parse(await readFile(new URL(`../fixtures/edgar/normalization/${ticker}.json`,import.meta.url),'utf8')); const n=normalize(x.facts,x.submissions,'2026-12-08'), p=n.annuals.at(-1)!; assert.equal(p.fiscalLabel,label); assert.equal(n.value(metric,p).value,expected); }
});

test('overlapping tags are not summed and unverified split comparability stays explicit', async () => {
 const tsla=JSON.parse(await readFile(new URL('../fixtures/edgar/normalization/tsla.json',import.meta.url),'utf8'));const tn=normalize(tsla.facts,tsla.submissions,'2026-12-08'), revenue=tn.value('revenue',tn.annuals.at(-1)!);
 assert.equal(revenue.value,94827000000);assert.equal(new Set(revenue.sources.map(s=>s.concept)).size,2);
 const crwd=JSON.parse(await readFile(new URL('../fixtures/edgar/normalization/crwd.json',import.meta.url),'utf8'));const cn=normalize(crwd.facts,crwd.submissions,'2026-12-08');assert.equal(cn.value('dilutedEps',cn.annuals.at(-1)!).status,'reported');
 const conflicting=structuredClone(facts);conflicting.facts['us-gaap'].Revenues={label:'',description:'',units:{USD:[obs(699,'2024-12-31','d','2025-02-01')]}};const n=normalize(conflicting,sub,'2025-03-01');assert.equal(n.value('revenue',n.annuals[0]).status,'conflicted');
});
