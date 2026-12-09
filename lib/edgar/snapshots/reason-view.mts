import type { FundamentalsResponse } from '../../data/fundamentals.mts';

export function financialsReasonKey(response: FundamentalsResponse) {
  if (response.status === 'unsupported') {
    if (['unsupported_taxonomy','no_supported_facts','unsupported_unit','conflicting_observations','unsupported_period_or_form'].includes(response.reason ?? '')) return 'financials.insufficientEvidence';
    if (response.reason === 'fund_profile' || response.issuer?.profile === 'fund') return 'financials.fund';
    if (response.reason === 'classification_unknown') return 'financials.classificationUnknown';
    return 'financials.unsupported';
  }
  if (response.status === 'unavailable' || response.status === 'ambiguous') return response.reason === 'issuer_unmapped' ? 'financials.unmapped' : 'financials.unavailable';
  return response.issuer?.profile === 'unknown' ? 'financials.insufficientEvidence' : 'financials.pending';
}
