import { normalize } from '../normalization/normalize.mts';
import { metrics, type Metric } from '../normalization/registry.mts';
import type { Period, Selection, Source } from '../normalization/model.mts';
import type { CompanyFacts, Submissions } from '../schema.mts';
import type { Mapping } from '../identity.mts';

export const fundamentalsVersion = '1.0.0';
export type Point = { id: string; period: Period; value: number | null; scope: 'consolidated' | 'parent' | 'per-share' | 'derived'; status: 'reported' | 'derived' | 'missing' | 'conflicted' | 'noncomparable' | 'not_meaningful'; unit: string; formula: string; sources: Source[]; inputs: Point[]; methodologyVersion: string };
const usable = (p: Point) => (p.status === 'reported' || p.status === 'derived') && p.value !== null && Number.isFinite(p.value);
const concepts = (p: Point) => new Set(p.sources.map(s => s.concept));
const comparableMetric = (a:Point,b:Point) => usable(a) && usable(b) && a.id===b.id && a.unit===b.unit && a.scope===b.scope && concepts(a).size>0 && [...concepts(a)].sort().join('|') === [...concepts(b)].sort().join('|');
const sameBasis = (points: Point[]) => points.every(p => usable(p) && p.unit === points[0].unit && p.scope === points[0].scope && concepts(p).size === 1 && [...concepts(p)][0] === [...concepts(points[0])][0]);
const safeSum = (values: number[]) => { let total=0; for(const value of values) { total+=value; if(!Number.isSafeInteger(total)) return NaN; } return total; };
const next = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);
function raw(metric: Metric, p: Period, value: Selection): Point {
  return { id: metric, period:value.period, value:value.value, scope:value.scope, status:value.status, unit:value.unit, formula:value.reason, sources:value.sources, inputs:(value.operands ?? []).map(v=>raw(metric,v.period,v)), methodologyVersion:fundamentalsVersion };
}
const inputScope = (inputs:Point[]):Point['scope'] => inputs.length && inputs.every(p=>p.scope===inputs[0].scope) ? inputs[0].scope : 'derived';
function missing(id: string, period: Period, unit: string, reason: string, inputs: Point[] = [], status: Point['status'] = 'missing'): Point {
  return { id, period, value:null, scope:inputScope(inputs), status, unit, formula:reason, sources:inputs.flatMap(p=>p.sources), inputs, methodologyVersion:fundamentalsVersion };
}
const blockedStatus = (inputs:Point[]):Point['status'] => inputs.some(p=>p.status==='conflicted')?'conflicted':inputs.some(p=>p.status==='noncomparable')?'noncomparable':'missing';
function derived(id: string, period: Period, unit: string, formula: string, inputs: Point[], calculate: () => number): Point {
  if (inputs.some(p => !usable(p))) return missing(id,period,unit,`${formula}; input unavailable or noncomparable`,inputs,blockedStatus(inputs));
  const value=calculate(); if (!Number.isFinite(value) || (unit === 'USD' && !Number.isSafeInteger(value) && !(Number.isSafeInteger(value * 2) && !Number.isInteger(value)))) return missing(id,period,unit,`${formula}; result not safely representable`,inputs);
  return { id,period,value,scope:inputScope(inputs),status:'derived',unit,formula,sources:inputs.flatMap(p=>p.sources),inputs,methodologyVersion:fundamentalsVersion };
}
function ratio(id: string, p: Period, numerator: Point, denominator: Point, percent: boolean, formula: string, positiveDenominator = false): Point {
  if (numerator.period.start !== denominator.period.start || numerator.period.end !== denominator.period.end || numerator.period.kind !== denominator.period.kind) return missing(id,p,percent?'percent':'ratio',`${formula}; incompatible periods`,[numerator,denominator]);
  if (!usable(numerator) || !usable(denominator)) return missing(id,p,percent?'percent':'ratio',formula,[numerator,denominator],blockedStatus([numerator,denominator]));
  if (denominator.value === 0 || (positiveDenominator && denominator.value! <= 0)) return missing(id,p,percent?'percent':'ratio',`${formula}; denominator is not meaningful`,[numerator,denominator],'not_meaningful');
  return derived(id,p,percent?'percent':'ratio',formula,[numerator,denominator],()=>numerator.value! / denominator.value! * (percent?100:1));
}
function contiguousPeriods(periods: Period[]) { return periods.every((p,i)=>i===0 || (!!p.start && next(periods[i-1].end)===p.start)); }
function contiguous(points: Point[]) { return contiguousPeriods(points.map(p=>p.period)); }
function sum(id: string, p: Period, parts: Point[], formula: string): Point {
  if (!parts.length || !sameBasis(parts)) return missing(id,p,'USD',`${formula}; incompatible basis`,parts);
  return derived(id,p,parts[0].unit,formula,parts,()=>safeSum(parts.map(part=>part.value!)));
}
export function buildFundamentals(input: { mapping: Mapping; facts: CompanyFacts; submissions: Submissions; asOf: string; fetchedAt: string }) {
  const { mapping,facts,submissions,asOf,fetchedAt }=input;
  if (!Number.isFinite(Date.parse(fetchedAt))) throw Error('Valid retrieval timestamp required');
  if (!mapping.eligible || mapping.status !== 'verified' || !mapping.registrant || mapping.registrant.cik !== facts.cik || facts.cik !== submissions.cik) throw Error('Verified eligible issuer required');
  const n=normalize(facts,submissions,asOf);
  const metricIds=Object.keys(metrics) as Metric[];
  const annualPeriods=n.annuals.slice(-5), quarterPeriods=n.quarters.slice(-8);
  // Annual filings provide a TTM endpoint even where Q4 is not reconstructible.
  const ttmPeriods:Period[]=[...n.quarters,...n.annuals.filter(a=>a.start && !n.quarters.some(q=>q.end===a.end)).map(a=>({kind:'quarter' as const,start:null,end:a.end,fiscalYearEnd:a.end,fiscalLabel:a.fiscalLabel,quarter:null}))].sort((a,b)=>a.end.localeCompare(b.end));
  const get=(metric:Metric,p:Period)=>raw(metric,p,n.value(metric,p));
  function ttm(metric:Metric,endIndex:number):Point {
    const q=ttmPeriods[endIndex]; const span=ttmPeriods.slice(Math.max(0,endIndex-3),endIndex+1);
    const annual=n.annuals.find(a=>a.end===q.end && a.start);
    const period: Period={kind:'ttm',start:span.length===4 && contiguous(span.map(p=>get(metric,p)))?span[0].start:annual?.start??null,end:q.end,fiscalYearEnd:q.fiscalYearEnd,quarter:q.quarter,fiscalLabel:q.fiscalLabel};
    if (metrics[metric].kind==='instant') { const point=get(metric,{...q,kind:'instant',start:null});return {...point,period:{...period,kind:'instant',start:null},formula:'Latest point-in-time balance'}; }
    if (!metrics[metric].additive) return missing(metric,period,metrics[metric].unit,'TTM is not derived for nonadditive observations');
    if (span.length===4 && span[0].start && contiguous(span.map(p=>get(metric,p)))) { const result=sum(metric,period,span.map(p=>get(metric,p)),'Sum of four contiguous fiscal quarters'); if (usable(result)) return result; }
    if (annual) { const point=get(metric,annual); return {...point,period:{...period,start:annual.start},formula:'Latest completed fiscal year'}; }
    const previousAnnual = [...n.annuals].reverse().find(a => a.end < q.end && a.start);
    const currentYtd = n.ytd.find(y => y.end === q.end && y.quarter === q.quarter);
    const priorYtd = previousAnnual && n.ytd.find(y => y.fiscalYearEnd === previousAnnual.end && y.quarter === q.quarter);
    if (previousAnnual && currentYtd && priorYtd && q.quarter !== null && q.quarter < 4 && currentYtd.start === next(previousAnnual.end) && previousAnnual.start === priorYtd.start && currentYtd.start && priorYtd.start) {
      const duration = (x:Period) => (Date.parse(x.end)-Date.parse(x.start!))/86400000;
      const parts=[get(metric,previousAnnual),get(metric,currentYtd),get(metric,priorYtd)];
      if (Math.abs(duration(currentYtd)-duration(priorYtd))<=7 && sameBasis(parts)) {
        const ttmPeriod={...period,start:next(priorYtd.end)};
        return derived(metric,ttmPeriod,parts[0].unit,'Previous fiscal year + current YTD − comparable prior YTD',parts,()=>safeSum([parts[0].value!,parts[1].value!,-parts[2].value!]));
      }
    }
    return missing(metric,period,metrics[metric].unit,'Four comparable quarters or aligned fiscal YTD evidence unavailable');
  }
  function periodsSeries(periods:Period[]) {
    const all:Record<string,Point[]>={};
    for(const metric of metricIds) all[metric]=periods.map(p=>get(metric,p));
    return all;
  }
  const annual=periodsSeries(annualPeriods),quarterly=periodsSeries(quarterPeriods);
  const ttmIndices=ttmPeriods.map((_,i)=>i).slice(-8),ttmSeries:Record<string,Point[]>={};
  for(const metric of metricIds) ttmSeries[metric]=ttmIndices.map(i=>ttm(metric,i));
  function calculated(series:Record<string,Point[]>,periods:Period[],allPeriods:Period[],mode:'annual'|'quarter'|'ttm') {
    const keys=['fcfPpe','grossMargin','operatingMargin','netMargin','fcfMargin','currentRatio','revenueGrowth','netIncomeGrowth','roa','roe'];
    for(const key of keys)series[key]=[];
    for(let i=0;i<periods.length;i++) {
      const p=mode==='ttm'?series.revenue[i].period:periods[i], rev=series.revenue[i], net=series.netIncome[i], op=series.operatingCashFlow[i], capex=series.capexPpe[i];
      const periodsMatch=op.period.kind===capex.period.kind && op.period.start===capex.period.start && op.period.end===capex.period.end;
      const fcf=!periodsMatch ? missing('fcfPpe',op.period,'USD','Operating cash flow and PP&E periods differ',[op,capex]) : usable(capex) && capex.value! < 0 ? missing('fcfPpe',op.period,'USD','PP&E cash outflow has unexpected sign',[op,capex],'not_meaningful') : derived('fcfPpe',op.period,'USD','Operating cash flow minus cash PP&E additions',[op,capex],()=>op.value!-capex.value!);
      series.fcfPpe.push(fcf);
      series.grossMargin.push(ratio('grossMargin',p,series.grossProfit[i],rev,true,'Gross profit / revenue',true));
      series.operatingMargin.push(ratio('operatingMargin',p,series.operatingIncome[i],rev,true,'Operating income / revenue',true));
      series.netMargin.push(ratio('netMargin',p,net,rev,true,'Parent net income / revenue',true));
      series.fcfMargin.push(ratio('fcfMargin',p,fcf,rev,true,'PP&E-basis free cash flow / revenue',true));
      series.currentRatio.push(ratio('currentRatio',mode==='ttm'?{...p,kind:'instant',start:null}:p,series.currentAssets[i],series.currentLiabilities[i],false,'Current assets / current liabilities',true));
      const index=allPeriods.findIndex(x=>x.end===p.end), offset=mode==='annual'?1:4, prior=index>=offset?allPeriods[index-offset]:null;
      for(const [id,metric] of [['revenueGrowth','revenue'],['netIncomeGrowth','netIncome']] as const) {
        let previous:Point|undefined; const current=series[metric][i];
        if(prior && (mode==='annual' ? !!p.start && next(prior.end)===p.start : p.quarter===prior.quarter && contiguousPeriods(allPeriods.slice(index-4,index+1)))) {
          const candidate=mode==='ttm'?ttm(metric,index-4):get(metric,prior);
          const a=current.period,b=candidate.period;
          if(a.start && b.start && Math.abs((Date.parse(a.end)-Date.parse(a.start))-(Date.parse(b.end)-Date.parse(b.start)))<=7*86400000 && (mode!=='ttm' || next(b.end)===a.start)) previous=candidate;
        }
        if(!previous || !comparableMetric(current,previous)) { series[id].push(missing(id,current.period,'percent','Comparable prior fiscal period unavailable',previous?[current,previous]:[current],blockedStatus(previous?[current,previous]:[current]))); continue; }
        if(previous.value!<=0) { series[id].push(missing(id,current.period,'percent','Prior value must be positive',[current,previous],'not_meaningful')); continue; }
        series[id].push(derived(id,current.period,'percent','(Current − prior) / prior × 100',[current,previous],()=>safeSum([current.value!,-previous!.value!])/previous!.value!*100));
      }
      const returnWindow=mode!=='quarter' && !!prior && (mode==='annual' ? !!p.start && next(prior.end)===p.start : p.quarter===prior.quarter && contiguousPeriods(allPeriods.slice(index-4,index+1)));
      for(const [id,balance,numerator] of [['roa','assets',series.consolidatedNetIncome[i]],['roe','equity',net]] as const) {
        const annualIndex=annualPeriods.findIndex(a=>a.end===p.end);
        if(mode==='ttm' && numerator.formula==='Latest completed fiscal year' && annualIndex>=0) {const point=annual[id][annualIndex];series[id].push({...point,period:p,formula:`Year-end TTM: ${point.formula}`});continue;}
        if(!returnWindow || !prior) { series[id].push(missing(id,p,'percent',mode==='quarter'?'Quarterly returns are not annualized':'Comparable opening balance unavailable',[numerator]));continue; }
        const start=get(balance,{...prior,kind:'instant',start:null}),end=series[balance][i];
        if(!sameBasis([start,end])) {series[id].push(missing(id,p,'percent','Comparable opening and closing balances required',[numerator,start,end],blockedStatus([numerator,start,end])));continue;}
        if(start.value!<=0 || end.value!<=0) {series[id].push(missing(id,p,'percent','Positive opening and closing balances required',[numerator,start,end],'not_meaningful'));continue;}
        const avg=derived(`average-${balance}`,p,'USD',`(Opening ${balance} + closing ${balance}) / 2`,[start,end],()=>safeSum([start.value!,end.value!])/2);
        series[id].push(ratio(id,p,numerator,avg,true,id==='roa'?'Consolidated net income / average assets':'Parent net income / average parent equity',true));
      }
    }
  }
  calculated(annual,annualPeriods,n.annuals,'annual');calculated(quarterly,quarterPeriods,n.quarters,'quarter');calculated(ttmSeries,ttmIndices.map(i=>ttmPeriods[i]),ttmPeriods,'ttm');
  const labels:Record<string,string>={revenue:'Revenue',grossProfit:'Gross profit',operatingIncome:'Operating income',netIncome:'Net income attributable to parent',consolidatedNetIncome:'Consolidated net income',dilutedEps:'Diluted EPS',assets:'Assets',liabilities:'Liabilities',equity:'Parent equity',currentAssets:'Current assets',currentLiabilities:'Current liabilities',cash:'Cash and equivalents',operatingCashFlow:'Operating cash flow',capexPpe:'Cash PP&E additions',capitalizedSoftware:'Cash software development',capitalizedIntangibles:'Cash intangible additions',dilutedShares:'Weighted-average diluted shares',sharesOutstanding:'Shares outstanding',fcfPpe:'Free cash flow (PP&E basis)',grossMargin:'Gross margin',operatingMargin:'Operating margin',netMargin:'Net margin',fcfMargin:'FCF margin (PP&E basis)',currentRatio:'Current ratio',revenueGrowth:'Revenue YoY growth',netIncomeGrowth:'Net income YoY growth',roa:'Return on assets',roe:'Return on equity'};
  const metadata=Object.fromEntries(Object.entries(labels).map(([id,label])=>[id,{id,label,unit:annual[id]?.[0]?.unit ?? quarterly[id]?.[0]?.unit ?? ttmSeries[id]?.[0]?.unit ?? (id in metrics ? metrics[id as Metric].unit : id==='fcfPpe'?'USD':id==='currentRatio'?'ratio':'percent')}]));
  const currentTtm=Object.fromEntries(Object.entries(ttmSeries).map(([id,points])=>[id,points.at(-1) ?? null]));
  const revenueCurrent=currentTtm.revenue;
  const boundary=revenueCurrent && usable(revenueCurrent) && revenueCurrent.period.start ? revenueCurrent.period.start : null;
  const priorTtm=Object.fromEntries(Object.entries(ttmSeries).map(([id,points])=>{
    const current=points.at(-1); const start=current?.period.kind==='instant'?boundary:current?.period.start;
    const prior=start ? points.find(p=>next(p.period.end)===start) : undefined;
    return [id,current && prior && comparableMetric(current,prior) ? prior : null];
  }));
  return { methodologyVersion:fundamentalsVersion, issuer:mapping.registrant, currency:'USD',asOf,fetchedAt,metadata,annual,quarterly,ttm:ttmSeries,currentTtm,priorTtm };
}
