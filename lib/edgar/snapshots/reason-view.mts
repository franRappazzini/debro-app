import type { FundamentalsResponse } from '../../data/fundamentals.mts';

export function financialsReasonKey(response: FundamentalsResponse) {
  if (response.status === 'unsupported') {
    if (response.reason === 'unsupported_taxonomy') return 'financials.unsupportedTaxonomy';
    if (response.reason === 'unsupported_unit') return 'financials.unsupportedUnit';
    if (response.reason === 'conflicting_observations') return 'financials.conflictingObservations';
    if (response.reason === 'unsupported_period_or_form') return 'financials.unsupportedPeriod';
    if (response.reason === 'no_supported_facts') return 'financials.insufficientEvidence';
    if (response.reason === 'fund_profile' || response.issuer?.profile === 'fund') return 'financials.fund';
    if (response.reason === 'classification_unknown') return 'financials.classificationUnknown';
    return 'financials.unsupported';
  }
  if (response.status === 'unavailable' || response.status === 'ambiguous') return response.reason === 'issuer_unmapped' ? 'financials.unmapped' : 'financials.unavailable';
  return response.issuer?.profile === 'unknown' ? 'financials.insufficientEvidence' : 'financials.pending';
}
