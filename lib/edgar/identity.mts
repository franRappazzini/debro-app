import type { CompanyFacts, RegistryRow, Submissions } from './schema.mts';
export type Security = { assetId: string; issuerId: string; underlyingSymbol: string; exchange: string | null; underlyingIsin: string | null; classification: string | null };
export type Mapping = { security: Security; status: 'candidate' | 'verified' | 'ambiguous' | 'unmapped' | 'unsupported' | 'unavailable'; reason: string; candidateCik?: string; registrant?: { cik: string; name: string; entityType: string | null; fiscalYearEnd: string | null }; profile?: 'operating' | 'fund' | 'specialized' | 'foreign' | 'unknown'; eligible: boolean };
// The predecessor XOM security was delisted in the 2026 reorganization. The
// catalog still identifies it by the old ISIN, so ticker reuse is insufficient.
// Remove this quarantine only after security-level continuity is verified.
export const hasUnresolvedSecurityIdentity = (security: { underlyingIsin: string | null }) => security.underlyingIsin === 'US30231G1022';
// SEC class separators are normalized explicitly; no suffix stripping or fuzzy matching.
const ticker = (s: string) => s.trim().toUpperCase().replace(/[.-]/g, '/');
const exchange = (s: string) => { const v = s.trim().toUpperCase(); return ({ 'NASDAQ GLOBAL SELECT MARKET': 'NASDAQ', 'NASDAQ GLOBAL MARKET': 'NASDAQ', 'NASDAQ CAPITAL MARKET': 'NASDAQ', 'NEW YORK STOCK EXCHANGE': 'NYSE' } as Record<string, string>)[v] ?? v; };
export function resolve(security: Security, rows: readonly RegistryRow[], submission?: Submissions | null, facts?: CompanyFacts | null): Mapping {
  const base = { security, eligible: false };
  if (hasUnresolvedSecurityIdentity(security)) return { ...base, status: 'unavailable', reason: 'Security identity requires corporate-action verification' };
  if (security.classification === 'etf') return { ...base, status: 'unsupported', profile: 'fund', reason: 'ETF or fund' };
  if (security.classification !== 'stock') return { ...base, status: 'unsupported', profile: 'unknown', reason: 'Unknown security classification' };
  if (!security.underlyingSymbol) return { ...base, status: 'unmapped', reason: 'Underlying ticker missing' };
  const matches = rows.filter(r => ticker(r.ticker) === ticker(security.underlyingSymbol) && (!security.exchange || (r.exchange !== null && exchange(r.exchange) === exchange(security.exchange))));
  const ids = [...new Set(matches.map(m => m.cik))];
  if (!ids.length) return { ...base, status: 'unmapped', reason: 'No exact ticker and exchange match' };
  if (ids.length > 1) return { ...base, status: 'ambiguous', reason: 'Multiple registrants match' };
  const candidateCik = ids[0];
  if (!security.exchange) return { ...base, candidateCik, status: 'candidate', reason: 'Catalog exchange evidence missing' };
  if (!submission) return { ...base, candidateCik, status: 'candidate', reason: 'Submissions verification pending' };
  if (submission.cik !== candidateCik || !submission.tickers.some((t, i) => ticker(t) === ticker(security.underlyingSymbol) && exchange(submission.exchanges[i]) === exchange(security.exchange!))) return { ...base, candidateCik, status: 'unavailable', reason: 'Submissions identity mismatch' };
  const registrant = { cik: submission.cik, name: submission.name, entityType: submission.entityType, fiscalYearEnd: submission.fiscalYearEnd };
  const forms = submission.recent.form as string[];
  if (forms.some(f => /^(20-F|40-F)(\/A)?$/.test(f)) || (facts && 'ifrs-full' in facts.facts && !('us-gaap' in facts.facts))) return { ...base, candidateCik, registrant, status: 'verified', profile: 'foreign', reason: 'Foreign reporting profile' };
  const sic = submission.sic && /^\d{4}$/.test(submission.sic) ? Number(submission.sic) : null;
  if (sic !== null && sic >= 6000 && sic <= 6799) return { ...base, candidateCik, registrant, status: 'verified', profile: 'specialized', reason: 'Financial or real estate SIC' };
  const gaap = facts?.facts['us-gaap'];
  const hasGaapObservations = !!gaap && Object.values(gaap).some(concept => Object.values(concept.units).some(observations => observations.length > 0));
  if (!facts || facts.cik !== candidateCik || !hasGaapObservations || sic === null || submission.entityType !== 'operating' || !forms.some(f => /^10-K(\/A)?$/.test(f))) return { ...base, candidateCik, registrant, status: 'verified', profile: 'unknown', reason: 'Operating profile or taxonomy evidence incomplete' };
  return { ...base, candidateCik, registrant, status: 'verified', profile: 'operating', reason: 'Verified US GAAP operating-company candidate', eligible: true };
}
