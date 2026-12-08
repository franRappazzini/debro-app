import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cik, registry, submissions, companyFacts } from '../../lib/edgar/schema.mts';
import { resolve } from '../../lib/edgar/identity.mts';
import { createEdgarClient } from '../../lib/edgar/client.mts';

test('canonical CIK and field-directed registry parsing', () => {
  assert.equal(cik(320193), '0000320193');
  for (const value of ['../320193', '0', -1, '10000000000']) assert.throws(() => cik(value));
  assert.deepEqual(registry({ fields: ['ticker', 'exchange', 'cik', 'name'], data: [['AAPL', 'Nasdaq', 320193, 'Apple']] })[0], { cik: '0000320193', name: 'Apple', ticker: 'AAPL', exchange: 'Nasdaq' });
});
test('preserves observations and rejects mismatches and malformed arrays', () => {
  const id = cik(320193), filings = { recent: { accessionNumber: [], filingDate: [], reportDate: [], form: [], primaryDocument: [] }, files: [] };
  const s = submissions({ cik: id, name: 'Apple', tickers: ['AAPL'], exchanges: ['Nasdaq'], filings }, id);
  const f = companyFacts({ cik: 320193, entityName: 'Apple', facts: { 'us-gaap': { Revenue: { label: 'Revenue', description: '', units: { USD: [{ val: 0, end: '2025-09-27', accn: 'example' }] } } } } }, id);
  assert.equal(f.facts['us-gaap'].Revenue.units.USD[0].val, 0);
  assert.throws(() => submissions({ cik: 1, name: 'Apple', tickers: [], exchanges: [], filings }, id));
  assert.throws(() => submissions({ cik: id, name: 'Apple', tickers: ['AAPL'], exchanges: [], filings }, id));
  const security = { assetId: 'aaplx', issuerId: 'issuer', underlyingSymbol: 'AAPL', exchange: 'NASDAQ', underlyingIsin: 'US0378331005', classification: 'stock' };
  const rows = [{ cik: id, name: 'Apple', ticker: 'AAPL', exchange: 'Nasdaq' }];
  assert.equal(resolve(security, rows, s, f).status, 'verified');
  assert.equal(resolve(security, rows, s, f).eligible, false);
  assert.equal(resolve({ ...security, exchange: null }, rows).status, 'candidate');
  assert.equal(resolve({ ...security, classification: 'etf' }, rows).status, 'unsupported');
  assert.equal(resolve(security, [...rows, { ...rows[0], cik: cik(2) }]).status, 'ambiguous');
});
test('client fails closed without configured contact and coalesces identical requests', async () => {
  assert.deepEqual(await createEdgarClient().registry(), { ok: false, error: 'unconfigured' });
  let calls = 0; const fetcher: typeof fetch = async () => { calls++; return new Response(JSON.stringify({ fields: ['cik', 'name', 'ticker', 'exchange'], data: [] }), { headers: { 'content-type': 'application/json' } }); };
  const client = createEdgarClient({ userAgent: 'Example test@example.org', fetcher });
  const [a, b] = await Promise.all([client.registry(), client.registry()]); assert.equal(calls, 1); assert.deepEqual(a, b); assert.equal(a.ok, true);
});
