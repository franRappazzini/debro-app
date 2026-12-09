import type { CompanyFacts, Submissions } from '../schema.mts';
import { metrics, methodologyVersion, type Metric } from './registry.mts';
import type { Period, Selection, Source } from './model.mts';

type Filing = { accession: string; filed: string; report: string; form: string };
const day = 86400000;
const days = (a: string, b: string) => (Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / day + 1;
const nextDay = (s: string) => new Date(Date.parse(`${s}T00:00:00Z`) + day).toISOString().slice(0, 10);
const iso = /^\d{4}-\d{2}-\d{2}$/;
const validDate = (value: string) => iso.test(value) && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
function filings(sub: Submissions, cutoff: string): Filing[] {
  const a = sub.recent;
  return (a.form as string[]).flatMap((form, i) => {
    const accession = String(a.accessionNumber[i]), filed = String(a.filingDate[i]), report = String(a.reportDate[i]);
    return /^(10-K|10-Q|20-F|40-F)(\/A)?$/.test(form) && validDate(filed) && validDate(report) && filed <= cutoff ? [{ accession, filed, report, form }] : [];
  });
}
function select(metric: Metric, period: Period, facts: CompanyFacts, known: Map<string, Filing>, cutoff: string): Selection {
  const definition = metrics[metric], sources: Source[] = [];
  const concepts = facts.facts['us-gaap'] ?? {};
  for (const tag of definition.tags) for (const observation of concepts[tag]?.units[definition.unit] ?? []) {
    const filing = observation.accn ? known.get(observation.accn) : undefined;
    if (!filing || observation.form !== filing.form || !observation.filed || observation.filed !== filing.filed || observation.filed > cutoff || observation.end !== period.end ||
        (definition.kind === 'instant' ? observation.start != null : observation.start !== period.start)) continue;
    sources.push({ taxonomy: 'us-gaap', concept: tag, unit: definition.unit, observation });
  }
  const base: Selection = { metric, period, unit: definition.unit, scope: definition.scope, methodologyVersion, asOf: cutoff, status: 'missing', value: null, reason: 'No matching supported observation', sources: [] };
  if (!sources.length) return base;
  // Latest eligible filing for each concept; distinct concepts must agree before precedence is used.
  const byConcept = new Map<string, Source[]>();
  for (const source of sources) { const previous = byConcept.get(source.concept) ?? []; previous.push(source); byConcept.set(source.concept, previous); }
  const selected: Source[] = [];
  for (const group of byConcept.values()) {
    group.sort((a, b) => b.observation.filed!.localeCompare(a.observation.filed!) || (a.observation.accn ?? '').localeCompare(b.observation.accn ?? ''));
    const latest = group.filter(s => s.observation.filed === group[0].observation.filed);
    if (new Set(latest.map(s => s.observation.val)).size > 1) return { ...base, status: 'conflicted', reason: 'Conflicting observations in latest filing', sources: latest };
    selected.push(latest[0]);
  }
  if (new Set(selected.map(s => s.observation.val)).size > 1) return { ...base, status: 'conflicted', reason: 'Supported concepts disagree', sources: selected };
  selected.sort((a, b) => (definition.tags as readonly string[]).indexOf(a.concept) - (definition.tags as readonly string[]).indexOf(b.concept));
  // A lone generic Revenues zero can be a tagged "no revenues" disclosure,
  // while a separately tagged issuer-specific total is reported elsewhere.
  if (metric === 'revenue' && selected.length === 1 && selected[0].concept === 'Revenues' && selected[0].observation.val === 0) return { ...base, reason: 'Generic zero revenue lacks total-revenue corroboration', sources: selected };
  const perShare = definition.scope === 'per-share';
  const revised = sources.some(s => s.concept === selected[0].concept && s.observation.val !== selected[0].observation.val);
  const reason = perShare ? 'Split comparability not independently established' : revised ? 'Earlier filing differs; revision comparability not independently established' : 'Latest compatible filing observation';
  return { ...base, status: 'reported', value: selected[0].observation.val, reason, sources: selected, history: sources.slice().sort((a, b) => (a.observation.filed ?? '').localeCompare(b.observation.filed ?? '') || (a.observation.accn ?? '').localeCompare(b.observation.accn ?? '') || a.concept.localeCompare(b.concept)) };
}

// Annual anchors require a report date and exact annual source durations.
export function normalize(facts: CompanyFacts, sub: Submissions, asOf: string) {
  if (!validDate(asOf) || facts.cik !== sub.cik) throw Error('Invalid identity or as-of date');
  const reports = filings(sub, asOf), known = new Map(reports.map(f => [f.accession, f]));
  const annualEnds = [...new Set(reports.filter(f => /^(10-K|20-F|40-F)/.test(f.form)).map(f => f.report))].sort();
  const concepts = facts.facts['us-gaap'] ?? {};
  const annuals: Period[] = annualEnds.map(end => {
    const starts = new Set<string>(); const labels = new Set<number>();
    for (const definition of Object.values(metrics)) if (definition.kind === 'duration' && definition.additive) for (const tag of definition.tags) for (const o of concepts[tag]?.units[definition.unit] ?? []) {
      const filing=o.accn ? known.get(o.accn) : undefined;
      if (filing && o.form===filing.form && o.filed===filing.filed && o.end === end && o.start && days(o.start, end) >= 330 && days(o.start, end) <= 380) { starts.add(o.start); if (filing.report === end && /^(10-K|20-F|40-F)/.test(filing.form) && o.fp === 'FY' && o.fy != null) labels.add(o.fy); }
    }
    return { kind: 'annual', start: starts.size === 1 ? [...starts][0] : null, end, fiscalYearEnd: end, fiscalLabel: labels.size === 1 ? `FY${[...labels][0]}` : null, quarter: null };
  });
  const quarterEnds = [...new Set(reports.filter(f => /^10-Q/.test(f.form)).map(f => f.report))].sort();
  const quarters: Period[] = [];
  for (const annual of annuals) {
    if (!annual.start) continue;
    const ends = quarterEnds.filter(end => end >= annual.start! && end < annual.end);
    // If Q2 is missing, infer its boundaries only when Q1 and the exact Q3
    // standalone duration independently bound a normal-length interval.
    if (ends.length === 2) {
      const q3starts = new Set<string>();
      for (const def of Object.values(metrics)) if (def.kind === 'duration') for (const tag of def.tags) for (const o of concepts[tag]?.units[def.unit] ?? []) {
        const f = o.accn ? known.get(o.accn) : undefined;
        if (f && /^10-Q/.test(f.form) && f.report === ends[1] && o.end === f.report && o.form === f.form && o.filed === f.filed && o.fp === 'Q3' && o.start && days(o.start,o.end)>=70 && days(o.start,o.end)<=110) q3starts.add(o.start);
      }
      const q3start=q3starts.size===1?[...q3starts][0]:null;
      const q2start=nextDay(ends[0]);
      const q2end=q3start ? new Date(Date.parse(`${q3start}T00:00:00Z`)-day).toISOString().slice(0,10) : null;
      if(q3start && q2end && days(annual.start,ends[0])>=70 && days(annual.start,ends[0])<=110 && days(q2start,q2end)>=70 && days(q2start,q2end)<=110 && days(nextDay(ends[1]),annual.end)>=70 && days(nextDay(ends[1]),annual.end)<=110) {
        const starts=[annual.start,q2start,q3start,nextDay(ends[1])], boundaries=[ends[0],q2end,ends[1],annual.end];
        for(let i=0;i<4;i++) quarters.push({kind:'quarter',start:starts[i],end:boundaries[i],fiscalYearEnd:annual.end,fiscalLabel:annual.fiscalLabel,quarter:i+1});
        continue;
      }
    }
    let start = annual.start;
    const boundaries = ends.length === 3 ? [...ends, annual.end] : ends;
    for (let i = 0; i < Math.min(boundaries.length, 4); i++) { const end = boundaries[i]; if (days(start, end) < 70 || days(start, end) > 110) break; quarters.push({ kind: 'quarter', start, end, fiscalYearEnd: annual.end, fiscalLabel: annual.fiscalLabel, quarter: i + 1 }); start = nextDay(end); }
  }
  const lastAnnual = annuals.at(-1);
  if (lastAnnual) {
    let start = nextDay(lastAnnual.end); const ends = quarterEnds.filter(end => end > lastAnnual.end);
    for (let i = 0; i < Math.min(ends.length, 3); i++) { const end = ends[i]; if (days(start, end) < 70 || days(start, end) > 110) break; quarters.push({ kind: 'quarter', start, end, fiscalYearEnd: null, quarter: i + 1 }); start = nextDay(end); }
  } else {
    // A recent registrant may have quarterly reports but no annual anchor yet.
    // Only exact standalone durations establish starts; instant facts can still
    // be shown at a report date when no duration is established.
    for (const end of quarterEnds) {
      const starts=new Set<string>(), labels=new Set<number>();
      for (const def of Object.values(metrics)) if(def.kind==='duration') for(const tag of def.tags) for(const o of concepts[tag]?.units[def.unit] ?? []) {
        const filing=o.accn ? known.get(o.accn) : undefined;
        if(!filing || !/^10-Q(?:\/A)?$/.test(filing.form) || filing.report!==end || o.form!==filing.form || o.filed!==filing.filed || o.end!==end || !o.start || days(o.start,end)<70 || days(o.start,end)>110) continue;
        starts.add(o.start);if(o.fp && /^Q[1-3]$/.test(o.fp)) labels.add(Number(o.fp[1]));
      }
      quarters.push({kind:'quarter',start:starts.size===1?[...starts][0]:null,end,fiscalYearEnd:null,quarter:labels.size===1?[...labels][0]:null});
    }
  }
  function value(metric: Metric, p: Period): Selection {
    if (!p.start && metrics[metric].kind === 'duration') return { metric, period: p, unit: metrics[metric].unit, scope: metrics[metric].scope, methodologyVersion, asOf, status: 'missing', value: null, reason: 'Fiscal boundary is ambiguous', sources: [] };
    const direct = select(metric, metrics[metric].kind === 'instant' ? { ...p, kind: 'instant', start: null } : p, facts, known, asOf);
    if (direct.status !== 'missing' || p.kind !== 'quarter' || !metrics[metric].additive || !p.start) return direct;
    const prior = quarters.find(q => q.end === new Date(Date.parse(`${p.start}T00:00:00Z`) - day).toISOString().slice(0, 10));
    const year = p.fiscalYearEnd ? annuals.find(a => a.end === p.fiscalYearEnd) : lastAnnual;
    const yearStart = p.fiscalYearEnd ? year?.start : year ? nextDay(year.end) : null;
    if (!prior || !yearStart || p.quarter === 1) return direct;
    const whole = select(metric, { ...p, kind: 'ytd', start: yearStart }, facts, known, asOf);
    const previous = select(metric, { ...prior, kind: 'ytd', start: yearStart }, facts, known, asOf);
    if (whole.status !== 'reported' || previous.status !== 'reported' || /comparability not independently established/.test(whole.reason) || /comparability not independently established/.test(previous.reason) || !whole.sources.some(a => previous.sources.some(b => a.concept === b.concept && a.observation.accn === b.observation.accn)) || !Number.isSafeInteger(whole.value) || !Number.isSafeInteger(previous.value)) return direct;
    const amount = whole.value! - previous.value!; if (!Number.isSafeInteger(amount)) return direct;
    return { ...direct, status: 'derived', value: amount, reason: 'Difference of compatible fiscal YTD observations', sources: [...whole.sources, ...previous.sources], operands: [whole, previous] };
  }
  const ytd: Period[] = quarters.flatMap(q => { const year = q.fiscalYearEnd ? annuals.find(a => a.end === q.fiscalYearEnd) : lastAnnual; const start = q.fiscalYearEnd ? year?.start : year ? nextDay(year.end) : null; return start ? [{ ...q, kind: 'ytd' as const, start }] : []; });
  const instants: Period[] = [...new Set([...annuals, ...quarters].map(p => p.end))].sort().map(end => ({ kind: 'instant', start: null, end, fiscalYearEnd: null, quarter: null }));
  return { methodologyVersion, cik: facts.cik, asOf, annuals, quarters, ytd, instants, value };
}
