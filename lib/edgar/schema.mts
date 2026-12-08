// EDGAR input validation. These structures preserve source observations; they do not select metrics.
export type Observation = { val: number; end: string; start?: string; accn?: string; form?: string; filed?: string; fy?: number; fp?: string; frame?: string };
export type CompanyFacts = { cik: string; entityName: string; facts: Record<string, Record<string, { label: string; description: string; units: Record<string, Observation[]> }>> };
export type RegistryRow = { cik: string; name: string; ticker: string; exchange: string };
export type Submissions = { cik: string; name: string; entityType: string | null; sic: string | null; fiscalYearEnd: string | null; tickers: string[]; exchanges: string[]; recent: Record<string, unknown[]>; files: unknown[] };
const obj = (v: unknown): Record<string, unknown> => { if (!v || typeof v !== 'object' || Array.isArray(v)) throw Error('invalid'); return v as Record<string, unknown>; };
const str = (v: unknown): string => { if (typeof v !== 'string' || v.length > 10000) throw Error('invalid'); return v; };
const strings = (v: unknown): string[] => { if (!Array.isArray(v)) throw Error('invalid'); return v.map(str); };
export function cik(value: unknown): string {
  if ((typeof value !== 'string' && typeof value !== 'number') || (typeof value === 'number' && !Number.isSafeInteger(value))) throw Error('invalid CIK');
  const s = String(value); if (!/^\d{1,10}$/.test(s) || !/[1-9]/.test(s)) throw Error('invalid CIK'); return s.padStart(10, '0');
}
export function registry(value: unknown): RegistryRow[] {
  const root = obj(value), fields = strings(root.fields), data = root.data;
  const names = ['cik', 'name', 'ticker', 'exchange'];
  if (new Set(fields).size !== fields.length || names.some(n => !fields.includes(n)) || !Array.isArray(data)) throw Error('invalid');
  return data.map(row => { if (!Array.isArray(row) || row.length !== fields.length) throw Error('invalid'); const get = (n: string) => row[fields.indexOf(n)]; return { cik: cik(get('cik')), name: str(get('name')), ticker: str(get('ticker')), exchange: str(get('exchange')) }; });
}
export function submissions(value: unknown, expected: string): Submissions {
  const root = obj(value); if (cik(root.cik) !== expected) throw Error('identity_mismatch');
  const filings = obj(root.filings), recent = obj(filings.recent), keys = ['accessionNumber', 'filingDate', 'reportDate', 'form', 'primaryDocument'];
  const arrays = Object.fromEntries(keys.map(k => [k, strings(recent[k])]));
  if (new Set(Object.values(arrays).map(a => a.length)).size !== 1 || !Array.isArray(filings.files)) throw Error('invalid');
  const tickers = strings(root.tickers), exchanges = strings(root.exchanges);
  if (tickers.length !== exchanges.length) throw Error('invalid');
  for (const file of filings.files) { const f = obj(file); str(f.name); if (f.filingFrom != null) str(f.filingFrom); if (f.filingTo != null) str(f.filingTo); }
  return { cik: expected, name: str(root.name), entityType: root.entityType == null ? null : str(root.entityType), sic: root.sic == null ? null : str(root.sic), fiscalYearEnd: root.fiscalYearEnd == null ? null : str(root.fiscalYearEnd), tickers, exchanges, recent: arrays, files: filings.files };
}
export function companyFacts(value: unknown, expected: string): CompanyFacts {
  const root = obj(value); if (cik(root.cik) !== expected) throw Error('identity_mismatch');
  const result: CompanyFacts['facts'] = {};
  for (const [taxonomy, concepts] of Object.entries(obj(root.facts))) {
    result[taxonomy] = {};
    for (const [name, raw] of Object.entries(obj(concepts))) {
      const concept = obj(raw), units: Record<string, Observation[]> = {};
      for (const [unit, values] of Object.entries(obj(concept.units))) {
        if (!unit || !Array.isArray(values)) throw Error('invalid');
        units[unit] = values.map(v => {
          const x = obj(v); if (typeof x.val !== 'number' || !Number.isFinite(x.val) || (Number.isInteger(x.val) && !Number.isSafeInteger(x.val))) throw Error('invalid');
          const obs: Observation = { val: x.val, end: str(x.end) };
          for (const key of ['start', 'accn', 'form', 'filed', 'fp', 'frame'] as const) if (x[key] != null) obs[key] = str(x[key]);
          if (x.fy != null) { if (typeof x.fy !== 'number' || !Number.isSafeInteger(x.fy)) throw Error('invalid'); obs.fy = x.fy; }
          return obs;
        });
      }
      result[taxonomy][name] = { label: str(concept.label), description: str(concept.description), units };
    }
  }
  return { cik: expected, entityName: str(root.entityName), facts: result };
}
