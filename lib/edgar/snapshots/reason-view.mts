import type { FundamentalsResponse } from '../../data/fundamentals.mts';

export function financialsReasonKey(response: FundamentalsResponse) {
  if (response.status === 'unsupported') {
    if (response.reason === 'fund_profile' || response.issuer?.profile === 'fund') return 'financials.fund';
    if (response.reason === 'classification_unknown') return 'financials.classificationUnknown';
    if (response.issuer?.profile === 'specialized') return 'financials.specialized';
    if (response.issuer?.profile === 'foreign') return 'financials.foreign';
    return 'financials.unsupported';
  }
  if (response.status === 'unavailable' || response.status === 'ambiguous') return response.reason === 'issuer_unmapped' ? 'financials.unmapped' : 'financials.unavailable';
  return response.issuer?.profile === 'unknown' ? 'financials.insufficientEvidence' : 'financials.pending';
}
