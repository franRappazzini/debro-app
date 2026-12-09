import { cik, type Submissions } from '../schema.mts';
export type Filing = { form: string; filingDate: string; reportDate: string | null; accession: string; documentUrl: string };
const date = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().slice(0,10)===s;
export function archiveUrl(cikInput: string, accession: string, document: string): string | null {
  let id:string; try { id=cik(cikInput); } catch { return null; }
  if (!/^\d{10}-\d{2}-\d{6}$/.test(accession) || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(document) || document.includes('..')) return null;
  return `https://www.sec.gov/Archives/edgar/data/${Number(id)}/${accession.replaceAll('-','')}/${document}`;
}
export function filingList(sub: Submissions, limit=150): Filing[] {
  if (!Number.isInteger(limit) || limit<1 || limit>150) throw Error('Invalid limit');
  const a=sub.recent,seen=new Set<string>(); const result:Filing[]=[];
  for(let i=0;i<a.form.length;i++) {
    const form=a.form[i], filed=a.filingDate[i], report=a.reportDate[i], accession=a.accessionNumber[i], doc=a.primaryDocument[i];
    if(typeof form!=='string'|| !/^(?:10-K|10-Q|20-F|40-F|6-K|8-K|DEF 14A)(?:\/A)?$/.test(form)||typeof filed!=='string'||!date(filed)||typeof report!=='string'||(report!==''&&!date(report))||typeof accession!=='string'||typeof doc!=='string') continue;
    const url=archiveUrl(sub.cik,accession,doc);if(!url)continue;
    result.push({form,filingDate:filed,reportDate:report||null,accession,documentUrl:url});
  }
  result.sort((a,b)=>b.filingDate.localeCompare(a.filingDate)||b.accession.localeCompare(a.accession)||a.documentUrl.localeCompare(b.documentUrl));
  const unique=result.filter(f=>{if(seen.has(f.accession))return false;seen.add(f.accession);return true;});
  // Annual and quarterly reports must never be evicted by a high volume of 8-Ks;
  // this also keeps the change signature stable across refreshes.
  const primary=unique.filter(f=>/^(?:10-K|10-Q|20-F|40-F)(?:\/A)?$/.test(f.form));
  const secondary=unique.filter(f=>!/^(?:10-K|10-Q|20-F|40-F)(?:\/A)?$/.test(f.form));
  const kept=primary.length>=limit?primary.slice(0,limit):primary.concat(secondary.slice(0,limit-primary.length));
  return kept.sort((a,b)=>b.filingDate.localeCompare(a.filingDate)||b.accession.localeCompare(a.accession)||a.documentUrl.localeCompare(b.documentUrl));
}
