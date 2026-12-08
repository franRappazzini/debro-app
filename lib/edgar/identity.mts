import type { CompanyFacts, RegistryRow, Submissions } from './schema.mts';
export type Security = { assetId: string; issuerId: string; underlyingSymbol: string; exchange: string | null; underlyingIsin: string | null; classification: string | null };
export type Mapping = { security: Security; status: 'candidate' | 'verified' | 'ambiguous' | 'unmapped' | 'unsupported' | 'unavailable'; reason: string; registrant?: { cik: string; name: string; entityType: string | null; fiscalYearEnd: string | null }; eligible: boolean };
// Punctuation variants in share-class tickers and SEC exchange names are explicit, not fuzzy matching.
const ticker = (s: string) => s.trim().toUpperCase().replace(/[.-]/g, '/');
const exchange = (s: string) => { const v = s.trim().toUpperCase(); return ({ 'NASDAQ GLOBAL SELECT MARKET': 'NASDAQ', 'NASDAQ GLOBAL MARKET': 'NASDAQ', 'NASDAQ CAPITAL MARKET': 'NASDAQ', 'NEW YORK STOCK EXCHANGE': 'NYSE' } as Record<string, string>)[v] ?? v; };
export function resolve(security: Security, rows: readonly RegistryRow[], submission?: Submissions | null, facts?: CompanyFacts | null): Mapping {
  const base = { security, eligible: false };
  if (security.classification !== 'stock') return { ...base, status: 'unsupported', reason: 'Fund or unsupported security' };
  if (!security.underlyingSymbol) return { ...base, status: 'unmapped', reason: 'Underlying ticker missing' };
  const matches = rows.filter(r => ticker(r.ticker) === ticker(security.underlyingSymbol) && (!security.exchange || exchange(r.exchange) === exchange(security.exchange)));
  const ids = [...new Set(matches.map(m => m.cik))];
  if (!ids.length) return { ...base, status: 'unmapped', reason: 'No exact ticker and exchange match' };
  if (ids.length > 1) return { ...base, status: 'ambiguous', reason: 'Multiple registrants match' };
  if (!security.exchange) return { ...base, status: 'candidate', reason: 'Catalog exchange evidence missing' };
  if (!submission) return { ...base, status: 'candidate', reason: 'Submissions verification pending' };
  if (submission.cik !== ids[0] || !submission.tickers.some((t, i) => ticker(t) === ticker(security.underlyingSymbol) && exchange(submission.exchanges[i]) === exchange(security.exchange!))) return { ...base, status: 'unavailable', reason: 'Submissions identity mismatch' };
  const registrant = { cik: submission.cik, name: submission.name, entityType: submission.entityType, fiscalYearEnd: submission.fiscalYearEnd };
  // Eligibility is conservative: sector/foreign review is required before any issuer is enabled.
  if (!facts || facts.cik !== submission.cik) return { ...base, registrant, status: 'verified', reason: 'Taxonomy and sector review pending' };
  return { ...base, registrant, status: 'verified', reason: 'Sector and filing profile review pending' };
}
