import type { CompanyFacts } from '../schema.mts';
import type { Filing } from './filings.mts';

// Scheduled refresh slots are fixed UTC instants: Monday reconciles the whole
// catalog, Thursday refreshes incrementally. The slot is durable pass identity.
export const FULL_REFRESH_INTERVAL_MS = 7 * 86400000;
export function latestRefreshSlot(now: Date): { slot: Date; mode: 'full' | 'incremental' } {
  const time = now.getTime();
  if (!Number.isFinite(time)) throw Error('Invalid refresh time');
  const date = new Date(time);
  const day = date.getUTCDay(); // 0 Sunday .. 6 Saturday
  const hours = date.getUTCHours();
  // Days since the most recent Monday (or today when it is Monday before 04:00).
  let back = (day + 6) % 7;
  if (back === 0 && hours < 4) back = 7;
  const monday = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() - back, 4);
  if (time - monday >= 3 * 86400000) return { slot: new Date(monday + 3 * 86400000), mode: 'incremental' };
  return { slot: new Date(monday), mode: 'full' };
}

// Primary financial filings are the durable source evidence for a facts refresh.
// Amendments carry their own accession and therefore change the signature.
const primary = /^(?:10-K|10-Q|20-F|40-F)(?:\/A)?$/;
export function primaryFilings(filings: readonly Filing[]): Filing[] {
  return filings.filter(filing => primary.test(filing.form));
}
export function filingEvidence(filings: readonly Filing[]): string {
  return primaryFilings(filings)
    .map(filing => `${filing.form}:${filing.accession}`)
    .sort()
    .join('|');
}
export function evidenceKeys(signature: string | null): Set<string> {
  return new Set(signature ? signature.split('|').filter(Boolean) : []);
}

// SEC's Company Facts index can lag a newly accepted filing. A new primary
// filing counts as indexed when its accession appears in the facts payload, or
// when the payload already contains an observation filed on/after that filing.
export function laggingFilings(facts: CompanyFacts, filings: readonly Filing[], previousEvidence: string | null): Filing[] {
  const previous = evidenceKeys(previousEvidence);
  const accessions = new Set<string>();
  let latestFiled = '', observations = 0;
  for (const concepts of Object.values(facts.facts)) {
    for (const concept of Object.values(concepts)) {
      for (const observationsForUnit of Object.values(concept.units)) {
        for (const observation of observationsForUnit) {
          observations++;
          if (observation.accn) accessions.add(observation.accn);
          if (observation.filed && observation.filed > latestFiled) latestFiled = observation.filed;
        }
      }
    }
  }
  // An entirely empty facts payload is no indexing evidence: it is the
  // unsupported/no-evidence diagnostic, not an indefinitely lagging filing.
  if (!observations) return [];
  return primaryFilings(filings).filter(filing => {
    if (previous.has(`${filing.form}:${filing.accession}`)) return false;
    if (accessions.has(filing.accession)) return false;
    return !(latestFiled && latestFiled >= filing.filingDate);
  });
}

// Fair ordering for a scheduled pass: never attempted first, then unresolved
// work, then the oldest healthy check. Reference issuers get no permanent
// priority that could starve later CIKs.
export type RegistrantState = { state: string | null; attemptedAt: Date | string | null } | undefined;
export function prioritizeRegistrants(ciks: readonly string[], states: ReadonlyMap<string, RegistrantState>): string[] {
  const category = (state: RegistrantState) => !state ? 0 : state.state === 'failed' || state.state === 'partial' || state.state === 'pending' ? 1 : 2;
  const attempted = (state: RegistrantState) => {
    if (!state?.attemptedAt) return Number.NEGATIVE_INFINITY;
    const value = new Date(state.attemptedAt).getTime();
    return Number.isFinite(value) ? value : Number.NEGATIVE_INFINITY;
  };
  return [...new Set(ciks)].sort((a, b) => {
    const sa = states.get(a), sb = states.get(b);
    return category(sa) - category(sb) || attempted(sa) - attempted(sb) || a.localeCompare(b);
  });
}
