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

test('HTTP diagnostics, response limits, identity and fixed URL inputs', async () => {
  const agent = 'Example contact@example.org';
  for (const [status, error] of [[404, 'not_found'], [403, 'unavailable']] as const) {
    let calls = 0; const client = createEdgarClient({ userAgent: agent, fetcher: async () => { calls++; return new Response('', { status }); } });
    const result = await client.submissions(320193); assert.equal(result.ok, false); if (!result.ok) { assert.equal(result.error, error); assert.equal(result.status, status); } assert.equal(calls, 1);
  }
  for (const response of [new Response('<html>denied</html>', { headers: { 'content-type': 'text/html' } }), new Response('{', { headers: { 'content-type': 'application/json' } }), new Response('{}', { headers: { 'content-type': 'application/json', 'content-length': '20000001' } })]) {
    const client = createEdgarClient({ userAgent: agent, fetcher: async () => response }); const result = await client.registry(); assert.equal(result.ok, false); if (!result.ok) assert.equal(result.error, 'invalid_response');
  }
  const mismatch = createEdgarClient({ userAgent: agent, fetcher: async () => new Response('{"cik":1}', { headers: { 'content-type': 'application/json' } }) });
  const result = await mismatch.submissions(320193); assert.equal(result.ok, false); if (!result.ok) assert.equal(result.error, 'identity_mismatch');
  assert.equal((await mismatch.submissions('../test')).ok, false);
  const timeout = createEdgarClient({ userAgent: agent, fetcher: async () => { throw new DOMException('timeout', 'TimeoutError'); } });
  const timed = await timeout.registry(); assert.equal(timed.ok, false); if (!timed.ok) assert.equal(timed.error, 'timeout');
});

test('bounded retry honors cooldown and exhausted deadline', async () => {
  let clock = 1000, calls = 0; const waits: number[] = [];
  const client = createEdgarClient({ userAgent: 'Example contact@example.org', now: () => clock, sleep: async ms => { waits.push(ms); clock += ms; }, random: () => 0, fetcher: async () => {
    calls++; return calls === 1 ? new Response('', { status: 429, headers: { 'retry-after': '3' } }) : new Response('{"fields":["cik","name","ticker","exchange"],"data":[]}', { headers: { 'content-type': 'application/json' } });
  } });
  assert.equal((await client.registry()).ok, true); assert.equal(calls, 2); assert.ok(waits.reduce((a, b) => a + b, 0) >= 3000);
  const limited = createEdgarClient({ userAgent: 'Example contact@example.org', now: () => clock, sleep: async ms => { clock += ms; }, random: () => 0, fetcher: async () => new Response('', { status: 429, headers: { 'retry-after': '60' } }) });
  const result = await limited.registry(); assert.equal(result.ok, false); if (!result.ok) assert.equal(result.error, 'rate_limited');
});

test('identity verification and supported taxonomy are independent of descriptive profile', () => {
  const id = cik(320193), security = { assetId: 'aaplx', issuerId: 'issuer', underlyingSymbol: 'AAPL', exchange: 'NASDAQ', underlyingIsin: 'US0378331005', classification: 'stock' };
  const rows = [{ cik: id, ticker: 'AAPL', name: 'Apple', exchange: 'Nasdaq' }];
  const s = { cik: id, name: 'Apple', entityType: 'operating', sic: '3571', fiscalYearEnd: '0927', tickers: ['AAPL'], exchanges: ['Nasdaq'], recent: { form: ['10-K'] }, files: [] };
  const f = { cik: id, entityName: 'Apple', facts: { 'us-gaap': { Assets: { label: '', description: '', units: { USD: [{ val: 1, end: '2025-09-27' }] } } } } };
  assert.equal(resolve(security, rows, s, f).eligible, true);
  assert.equal(resolve(security, rows, { ...s, sic: '6021' }, f).profile, 'specialized');
  assert.equal(resolve(security, rows, { ...s, sic: '6021' }, f).eligible, true);
  assert.equal(resolve(security, rows, { ...s, recent: { form: ['20-F'] } }, f).profile, 'foreign');
  assert.equal(resolve(security, rows, { ...s, entityType: 'other', sic: null, recent: { form: ['20-F'] } }, f).eligible, true);
  assert.equal(resolve({ ...security, exchange: 'NYSE' }, rows, s, f).status, 'unmapped');
  assert.equal(resolve(security, rows, s, null).eligible, false);
  assert.equal(resolve(security, rows, s, { ...f, facts: { 'us-gaap': {} } }).eligible, false);
});

test('official reference samples retain source identity, filings and observations', async () => {
  const { readFile } = await import('node:fs/promises');
  const fixture = JSON.parse(await readFile(new URL('../fixtures/edgar/reference-2026-12-08.json', import.meta.url), 'utf8'));
  const expected: Record<string, string> = { AAPL: '0000320193', NVDA: '0001045810', TSLA: '0001318605', MSFT: '0000789019', CRWD: '0001535527' };
  assert.equal(fixture.companies.length, 5);
  for (const entry of fixture.companies) {
    assert.equal(entry.cik, expected[entry.ticker]);
    assert.ok(fixture.registry.some((r: { ticker: string; cik: string }) => r.ticker === entry.ticker && r.cik === entry.cik));
    const sub = entry.submissions;
    const parsed = submissions({ ...sub, filings: { recent: sub.recent, files: sub.files } }, entry.cik);
    assert.equal(parsed.cik, entry.cik); assert.ok(parsed.recent.form.length);
    const facts = companyFacts(entry.facts, entry.cik); assert.ok(Object.keys(facts.facts['us-gaap']).length);
    const observations = Object.values(facts.facts['us-gaap']).flatMap(c => Object.values(c.units).flat());
    assert.ok(observations.length > 0); assert.ok(observations.some(o => o.accn && o.filed && o.end));
  }
});

test('shared scheduler serializes distinct requests and respects 403 cooldown', async () => {
  let clock = 0, inFlight = 0, maxInFlight = 0, calls = 0;
  const times: number[] = [];
  const client = createEdgarClient({ userAgent: 'Example contact@example.org', now: () => clock, sleep: async ms => { clock += ms; }, fetcher: async () => {
    times.push(clock); calls++; inFlight++; maxInFlight = Math.max(maxInFlight, inFlight); await Promise.resolve(); inFlight--;
    return new Response('', { status: 403 });
  } });
  const results = await Promise.all([client.registry(), client.submissions(320193)]);
  assert.equal(maxInFlight, 1); assert.equal(calls, 1); assert.equal(times.length, 1);
  assert.equal(results[1].ok, false); if (!results[1].ok) assert.equal(results[1].error, 'rate_limited');
});

test('valid empty facts stay empty and reject invalid dates and unsafe integers', () => {
  const id = cik(320193);
  assert.deepEqual(Object.keys(companyFacts({ cik: id, entityName: 'Apple', facts: {} }, id).facts), []);
  for (const obs of [{ val: Number.MAX_SAFE_INTEGER + 1, end: '2025-09-27' }, { val: 1, end: '2025-02-30' }]) {
    assert.throws(() => companyFacts({ cik: id, entityName: 'Apple', facts: { 'us-gaap': { Test: { label: null, description: null, units: { USD: [obs] } } } } }, id));
  }
});

test('share classes retain separate identities with a shared registrant', () => {
  const id = cik(1067983);
  const rows = [{ cik: id, name: 'Company', ticker: 'BRK.A', exchange: 'NYSE' }, { cik: id, name: 'Company', ticker: 'BRK.B', exchange: 'NYSE' }];
  const security = { assetId: 'classa', issuerId: 'issuer', underlyingSymbol: 'BRK-A', exchange: 'NYSE', underlyingIsin: 'example', classification: 'stock' };
  const a = resolve(security, rows), b = resolve({ ...security, assetId: 'classb', underlyingSymbol: 'BRK.B' }, rows);
  assert.equal(a.candidateCik, id); assert.equal(b.candidateCik, id); assert.notEqual(a.security.assetId, b.security.assetId);
  assert.equal(resolve({ ...security, underlyingSymbol: 'MISSING' }, rows).status, 'unmapped');
});

test('transient server errors retry boundedly and oversized streamed data fails', async () => {
  let clock = 0, calls = 0;
  const retry = createEdgarClient({ userAgent: 'Example contact@example.org', now: () => clock, sleep: async ms => { clock += ms; }, random: () => 0, fetcher: async () => { calls++; return new Response('', { status: 503, headers: { 'retry-after': '1' } }); } });
  const result = await retry.registry(); assert.equal(calls, 3); assert.equal(result.ok, false); if (!result.ok) assert.equal(result.status, 503);
  const body = new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(20_000_001)); controller.close(); } });
  const large = createEdgarClient({ userAgent: 'Example contact@example.org', fetcher: async () => new Response(body, { headers: { 'content-type': 'application/json' } }) });
  const rejected = await large.registry(); assert.equal(rejected.ok, false); if (!rejected.ok) assert.equal(rejected.error, 'invalid_response');
});
