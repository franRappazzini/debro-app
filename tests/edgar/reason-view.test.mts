import { test } from 'node:test';
import assert from 'node:assert/strict';
import { financialsReasonKey } from '../../lib/edgar/snapshots/reason-view.mts';
import type { FundamentalsResponse } from '../../lib/data/fundamentals.mts';

const base: FundamentalsResponse = { assetId: 'example', status: 'unsupported', reason: null, source: 'SEC EDGAR' };
test('financials state explains the evidence or methodology without claiming SEC filings are absent', () => {
  assert.equal(financialsReasonKey({...base, reason:'fund_profile'}), 'financials.fund');
  assert.equal(financialsReasonKey({...base, reason:'classification_unknown'}), 'financials.classificationUnknown');
  assert.equal(financialsReasonKey({...base, issuer:{profile:'specialized'}}), 'financials.specialized');
  assert.equal(financialsReasonKey({...base, issuer:{profile:'foreign'}}), 'financials.foreign');
  assert.equal(financialsReasonKey({...base, status:'pending', issuer:{profile:'unknown'}}), 'financials.insufficientEvidence');
  assert.equal(financialsReasonKey({...base, status:'pending'}), 'financials.pending');
  assert.equal(financialsReasonKey({...base, status:'unavailable', reason:'issuer_unmapped'}), 'financials.unmapped');
  assert.equal(financialsReasonKey({...base, status:'unavailable', reason:'storage_unavailable'}), 'financials.unavailable');
});
