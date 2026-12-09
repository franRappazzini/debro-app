import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {buildFundamentals} from '../../lib/edgar/fundamentals/engine.mts';
import type {CompanyFacts, Submissions} from '../../lib/edgar/schema.mts';
import type {Mapping} from '../../lib/edgar/identity.mts';
const mapping=(cik:string,name='Synthetic'):Mapping=>({security:{assetId:'synthetic',issuerId:'issuer',underlyingSymbol:'SYN',exchange:'NYSE',underlyingIsin:null,classification:'stock'},status:'verified',eligible:true,reason:'fixture',registrant:{cik,name,entityType:'operating',fiscalYearEnd:'1231'}});
const id='0000000001';
function synthetic() {
 const forms=['10-K','10-Q','10-Q','10-Q','10-K'], acc=['a','b','c','d','e'], filed=['2024-02-01','2024-05-01','2024-08-01','2024-11-01','2025-02-01'], ends=['2023-12-31','2024-03-31','2024-06-30','2024-09-30','2024-12-31'];
 const submissions:Submissions={cik:id,name:'Synthetic',entityType:'operating',sic:'1234',fiscalYearEnd:'1231',tickers:['SYN'],exchanges:['NYSE'],files:[],recent:{form:forms,accessionNumber:acc,filingDate:filed,reportDate:ends,primaryDocument:['a','b','c','d','e']}};
 const facts:CompanyFacts={cik:id,entityName:'Synthetic',facts:{'us-gaap':{}}};
 function add(tag:string,val:number,i:number,start?:string) { const concepts=facts.facts['us-gaap'];const concept=concepts[tag]??={label:'',description:'',units:{USD:[]}};concept.units.USD.push({val,end:ends[i],...(start?{start}:{}),accn:acc[i],filed:filed[i],form:forms[i],...(i===0?{fy:2023,fp:'FY'}:i===4?{fy:2024,fp:'FY'}:{})}); }
 for(const [tag,prior,current] of [['RevenueFromContractWithCustomerExcludingAssessedTax',800,1000],['NetIncomeLoss',20,40],['ProfitLoss',30,50],['GrossProfit',400,500],['OperatingIncomeLoss',80,100],['NetCashProvidedByUsedInOperatingActivities',70,100],['PaymentsToAcquirePropertyPlantAndEquipment',10,20]] as const){add(tag,prior,0,'2023-01-01');add(tag,current,4,'2024-01-01');}
 for(const [tag,prior,current] of [['Assets',400,500],['StockholdersEquity',100,200],['AssetsCurrent',100,120],['LiabilitiesCurrent',50,60]] as const){add(tag,prior,0);add(tag,current,4);}
 for(const [i,start] of [[1,'2024-01-01'],[2,'2024-04-01'],[3,'2024-07-01'],[4,'2024-10-01']] as const)add('RevenueFromContractWithCustomerExcludingAssessedTax',250,i,start);
 return {facts,submissions,asOf:'2025-03-01',fetchedAt:'2025-03-01T00:00:00Z',mapping:mapping(id)};
}
test('annual ratios, PP&E FCF and TTM preserve fiscal inputs and true zero',()=>{
 const result=buildFundamentals(synthetic()), last=(id:string)=>result.annual[id].at(-1)!;
 assert.equal(last('fcfPpe').value,80);assert.equal(last('currentRatio').value,2);assert.equal(last('currentRatio').period.kind,'instant');assert.equal(last('grossMargin').value,50);assert.equal(last('revenueGrowth').value,25);
 assert.ok(Math.abs(last('roa').value!-50/450*100)<1e-10);assert.ok(Math.abs(last('roe').value!-40/150*100)<1e-10);
 assert.equal(result.currentTtm.revenue?.value,1000);assert.equal(result.currentTtm.revenue?.period.kind,'ttm');assert.equal(result.currentTtm.assets?.period.kind,'instant');assert.equal(result.annual.assets.at(-1)?.period.kind,'instant');assert.equal(result.quarterly.assets.at(-1)?.period.kind,'instant');assert.equal(result.quarterly.roe.at(-1)?.status,'missing');assert.equal(result.currentTtm.dilutedEps?.status,'missing');
});
test('zero bases, missing or negative capex, and unauthorized identity fail honestly',()=>{
 const input=synthetic(), concepts=input.facts.facts['us-gaap'];concepts.RevenueFromContractWithCustomerExcludingAssessedTax.units.USD.find(o=>o.end==='2023-12-31')!.val=0;concepts.LiabilitiesCurrent.units.USD.find(o=>o.end==='2024-12-31')!.val=0;concepts.PaymentsToAcquirePropertyPlantAndEquipment.units.USD.find(o=>o.end==='2024-12-31')!.val=-20;
 const result=buildFundamentals(input);assert.equal(result.annual.revenueGrowth.at(-1)?.status,'not_meaningful');assert.equal(result.annual.currentRatio.at(-1)?.status,'not_meaningful');assert.equal(result.annual.fcfPpe.at(-1)?.status,'not_meaningful');
 delete concepts.PaymentsToAcquirePropertyPlantAndEquipment;assert.equal(buildFundamentals(input).annual.fcfPpe.at(-1)?.status,'missing');
 assert.throws(()=>buildFundamentals({...input,mapping:{...input.mapping,eligible:false}}));
});
test('official reference calculations preserve independent filing values and gaps',async()=>{
 const load=async(t:string)=>JSON.parse(await readFile(new URL(`../fixtures/edgar/normalization/${t}.json`,import.meta.url),'utf8'));
 const a=await load('aapl'); const result=buildFundamentals({facts:a.facts,submissions:a.submissions,mapping:mapping(a.facts.cik,a.facts.entityName),asOf:'2026-12-08',fetchedAt:'2026-12-08T19:00:00Z'});
 assert.equal(result.annual.fcfPpe.at(-1)?.value,145097000000-9041000000);
 const q3=result.ttm.revenue.find(p=>p.period.end==='2026-06-27')!;assert.equal(q3.value,416161000000+364357000000-313695000000);assert.equal(q3.inputs.length,3);assert.equal(q3.period.kind,'ttm');
 const n=await load('nvda');const nvda=buildFundamentals({facts:n.facts,submissions:n.submissions,mapping:mapping(n.facts.cik,n.facts.entityName),asOf:'2026-12-08',fetchedAt:'2026-12-08T19:00:00Z'});assert.equal(nvda.annual.fcfPpe.at(-1)?.status,'missing');
});

test('a filed annual total remains a TTM endpoint when quarterly filings are missing',()=>{
 const input=synthetic();for(const key of Object.keys(input.submissions.recent))input.submissions.recent[key]=input.submissions.recent[key].filter((_,i)=>i===0||i===4);
 const result=buildFundamentals(input);assert.equal(result.quarterly.revenue.length,0);assert.equal(result.currentTtm.revenue?.value,1000);assert.equal(result.currentTtm.revenue?.period.kind,'ttm');assert.equal(result.priorTtm.revenue?.value,800);assert.ok(Math.abs(result.currentTtm.roe!.value!-40/150*100)<1e-10);assert.ok(Math.abs(result.currentTtm.roa!.value!-50/450*100)<1e-10);
});

test('missing intervening quarter stays a gap without hiding an evidenced later quarter',()=>{
 const input=synthetic();for(const key of Object.keys(input.submissions.recent))input.submissions.recent[key]=input.submissions.recent[key].filter((_,i)=>i!==2);
 const revenue=input.facts.facts['us-gaap'].RevenueFromContractWithCustomerExcludingAssessedTax.units.USD;const q3=revenue.find(o=>o.start==='2024-07-01')!;q3.fp='Q3';
 const result=buildFundamentals(input);const q2=result.quarterly.revenue.find(p=>p.period.end==='2024-06-30');const next=result.quarterly.revenue.find(p=>p.period.end==='2024-09-30');assert.equal(q2?.status,'missing');assert.equal(next?.value,250);assert.equal(next?.period.quarter,3);
});

test('losses and observed zero capex are preserved with signed-base growth',()=>{
 const input=synthetic(), facts=input.facts.facts['us-gaap'];
 facts.NetIncomeLoss.units.USD.find(o=>o.end==='2023-12-31')!.val=-20;facts.NetIncomeLoss.units.USD.find(o=>o.end==='2024-12-31')!.val=-40;
 facts.PaymentsToAcquirePropertyPlantAndEquipment.units.USD.find(o=>o.end==='2024-12-31')!.val=0;
 const result=buildFundamentals(input);assert.equal(result.annual.fcfPpe.at(-1)?.value,100);assert.equal(result.annual.netMargin.at(-1)?.value,-4);assert.equal(result.annual.netIncomeGrowth.at(-1)?.value,-100);assert.ok(result.annual.roe.at(-1)!.value!<0);
});

test('negative revenue and equity use defined signed denominators; zero average is missing',()=>{
 const input=synthetic(), facts=input.facts.facts['us-gaap'];
 facts.RevenueFromContractWithCustomerExcludingAssessedTax.units.USD.find(o=>o.end==='2024-12-31'&&o.start==='2024-01-01')!.val=-1000;
 const balances=facts.StockholdersEquity.units.USD;balances.find(o=>o.end==='2023-12-31')!.val=-100;balances.find(o=>o.end==='2024-12-31')!.val=-200;
 const r=buildFundamentals(input);assert.equal(r.annual.netMargin.at(-1)?.value,-4);assert.ok(Math.abs(r.annual.roe.at(-1)!.value!-40/-150*100)<1e-10);
 balances.find(o=>o.end==='2024-12-31')!.val=100;assert.equal(buildFundamentals(input).annual.roe.at(-1)?.status,'not_meaningful');
});

test('conflicting and mismatched source facts do not generate derived results',()=>{
 const input=synthetic(), concepts=input.facts.facts['us-gaap'];const rev=concepts.RevenueFromContractWithCustomerExcludingAssessedTax.units.USD.find(o=>o.end==='2024-12-31'&&o.start==='2024-01-01')!;
 concepts.Revenues={label:'',description:'',units:{USD:[{...rev,val:999}]}};const result=buildFundamentals(input);assert.equal(result.annual.revenue.at(-1)?.status,'conflicted');assert.equal(result.annual.grossMargin.at(-1)?.status,'conflicted');
 const currency=synthetic(), cash=currency.facts.facts['us-gaap'].NetCashProvidedByUsedInOperatingActivities;cash.units.EUR=cash.units.USD;delete cash.units.USD;assert.equal(buildFundamentals(currency).annual.fcfPpe.at(-1)?.status,'missing');
});

test('five reference issuers retain annual lineage, signed values and bounded history',async()=>{
 const cases=[['aapl',132175000000,136056000000],['nvda',120067000000,null],['tsla',3794000000,6220000000],['msft',133749000000,66987000000],['crwd',-162502000,1310241000]] as const;
 for(const [ticker,net,fcf] of cases){const x=JSON.parse(await readFile(new URL(`../fixtures/edgar/normalization/${ticker}.json`,import.meta.url),'utf8'));const r=buildFundamentals({facts:x.facts,submissions:x.submissions,mapping:mapping(x.facts.cik,x.facts.entityName),asOf:'2026-12-08',fetchedAt:'2026-12-08T19:00:00Z'});assert.equal(r.annual.netIncome.at(-1)?.value,net);assert.equal(r.annual.fcfPpe.at(-1)?.value,fcf);assert.equal(r.annual.netIncome.length,5);assert.equal(r.quarterly.netIncome.length,8);assert.ok(r.ttm.netIncome.length<=8);assert.ok(r.annual.netIncome.at(-1)!.sources[0].observation.accn);}
});

test('a same-filing fiscal Q4 derivation retains operand lineage',()=>{
 const input=synthetic();input.facts.facts['us-gaap'].NetIncomeLoss.units.USD.push({val:30,start:'2024-01-01',end:'2024-09-30',accn:'e',filed:'2025-02-01',form:'10-K'});
 const r=buildFundamentals(input),q4=r.quarterly.netIncome.find(p=>p.period.end==='2024-12-31');assert.equal(q4?.status,'derived');assert.equal(q4?.value,10);assert.equal(q4?.inputs.length,2);assert.equal(q4?.scope,'parent');
});

test('reference TTM net income uses separately verified fiscal YTD inputs',async()=>{
 const cases=[['nvda',120067000000,118010000000,45197000000,192880000000],['tsla',3794000000,2378000000,2954000000,3218000000],['msft',133749000000,36629000000,27747000000,142631000000]] as const;
 for(const [ticker,fy,current,prior,expected] of cases){const x=JSON.parse(await readFile(new URL(`../fixtures/edgar/normalization/${ticker}.json`,import.meta.url),'utf8'));const r=buildFundamentals({facts:x.facts,submissions:x.submissions,mapping:mapping(x.facts.cik,x.facts.entityName),asOf:'2026-12-08',fetchedAt:'2026-12-08T19:00:00Z'}),p=r.currentTtm.netIncome!;assert.equal(p.value,expected);assert.deepEqual(p.inputs.map(x=>x.value),[fy,current,prior]);}
});
test('parent and consolidated income remain separate when noncontrolling interests exist',async()=>{
 const x=JSON.parse(await readFile(new URL('../fixtures/edgar/normalization/tsla.json',import.meta.url),'utf8'));const r=buildFundamentals({facts:x.facts,submissions:x.submissions,mapping:mapping(x.facts.cik,x.facts.entityName),asOf:'2026-12-08',fetchedAt:'2026-12-08T19:00:00Z'});assert.equal(r.annual.netIncome.at(-1)?.value,3794000000);assert.equal(r.annual.consolidatedNetIncome.at(-1)?.value,3855000000);assert.equal(r.annual.netIncome.at(-1)?.scope,'parent');assert.equal(r.annual.consolidatedNetIncome.at(-1)?.scope,'consolidated');
});

test('average balances retain a half-dollar without rounding',()=>{
 const input=synthetic();input.facts.facts['us-gaap'].StockholdersEquity.units.USD.find(o=>o.end==='2023-12-31')!.val=101;const r=buildFundamentals(input);assert.ok(Math.abs(r.annual.roe.at(-1)!.value!-40/150.5*100)<1e-10);
});

test('historical growth uses evidence outside the visible window and prior TTM is adjacent',async()=>{
 const x=JSON.parse(await readFile(new URL('../fixtures/edgar/normalization/aapl.json',import.meta.url),'utf8'));const r=buildFundamentals({facts:x.facts,submissions:x.submissions,mapping:mapping(x.facts.cik,x.facts.entityName),asOf:'2026-12-08',fetchedAt:'2026-12-08T19:00:00Z'});
 const first=r.annual.revenueGrowth[0];assert.deepEqual(first.inputs.map(p=>p.value),[394328000000,365817000000]);assert.ok(Math.abs(first.value!-(394328000000-365817000000)/365817000000*100)<1e-10);
 assert.equal(r.currentTtm.revenue?.value,478834000000);assert.equal(r.priorTtm.revenue?.value,416161000000);assert.equal(r.ttm.revenue.length,8);assert.equal(r.ttm.revenueGrowth.length,8);assert.ok(Math.abs(r.ttm.revenueGrowth.at(-1)!.value!-(478834000000-416161000000)/416161000000*100)<1e-10);
});

test('five standalone quarterly parent-income observations match SEC filing contexts',async()=>{
 const cases=[['aapl','2026-06-27',29789000000],['nvda','2026-07-26',59688000000],['tsla','2026-09-30',787000000],['msft','2026-09-30',36629000000],['crwd','2026-10-31',24856000]] as const;
 for(const [ticker,end,expected] of cases){const x=JSON.parse(await readFile(new URL(`../fixtures/edgar/normalization/${ticker}.json`,import.meta.url),'utf8'));const r=buildFundamentals({facts:x.facts,submissions:x.submissions,mapping:mapping(x.facts.cik,x.facts.entityName),asOf:'2026-12-08',fetchedAt:'2026-12-08T19:00:00Z'});const p=r.quarterly.netIncome.find(p=>p.period.end===end);assert.equal(p?.status,'reported');assert.equal(p?.value,expected);}
});

test('Tesla annual return ratios use distinct parent and consolidated statement scopes',async()=>{
 const x=JSON.parse(await readFile(new URL('../fixtures/edgar/normalization/tsla.json',import.meta.url),'utf8'));const r=buildFundamentals({facts:x.facts,submissions:x.submissions,mapping:mapping(x.facts.cik,x.facts.entityName),asOf:'2026-12-08',fetchedAt:'2026-12-08T19:00:00Z'});
 assert.ok(Math.abs(r.annual.roa.at(-1)!.value!-3855/((122070+137806)/2)*100)<1e-10);assert.ok(Math.abs(r.annual.roe.at(-1)!.value!-3794/((72913+82137)/2)*100)<1e-10);
});
