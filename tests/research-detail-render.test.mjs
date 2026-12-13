import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { jsx, jsxs, Fragment } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import { getI18n } from '../lib/i18n/index.mts';
import * as reasonView from '../lib/edgar/snapshots/reason-view.mts';
import * as view from '../lib/edgar/snapshots/view.mts';
import * as filingView from '../lib/edgar/snapshots/filings-view.mts';
import { archiveUrl } from '../lib/edgar/snapshots/filings.mts';

function render(data, selected = 'financials', filter = 'all', visible = 25) {
  const source = ts.transpileModule(readFileSync(new URL('../app/broker/asset-financials.tsx', import.meta.url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS } }).outputText;
  const compiled = { exports: {} }; let state = 0;
  const states = [selected, 'income', 'annual', 'income', 'revenue', filter, visible, null, false];
  const wrap = ({ children }) => jsx('div', { children });
  vm.runInNewContext(source, { URL, module: compiled, exports: compiled.exports, require: name => {
    if (name === 'react') { let ids = 0; return { useState: () => [states[state++], () => {}], useEffect() {}, useId: () => `evidence-${ids++}` }; }
    if (name === 'react/jsx-runtime') return { jsx, jsxs, Fragment };
    if (name === '@tanstack/react-query') return { useQuery: () => ({ data, isPending: false, isError: false, refetch() {} }) };
    if (name === 'next/dynamic') return { default: () => () => null };
    if (name === '@/lib/i18n/index.mts') return { getI18n };
    if (name === '@/lib/data/fundamentals.mts') return { fundamentalsOptions: () => ({}) };
    if (name === '@/lib/edgar/snapshots/reason-view.mts') return reasonView;
    if (name === '@/lib/edgar/snapshots/view.mts') return view;
    if (name === '@/lib/edgar/snapshots/filings-view.mts') return filingView;
    if (name === '@/lib/edgar/snapshots/filings.mts') return { archiveUrl };
    if (name === '@/components/ui') return {
      Button: wrap, Disclosure: wrap, Skeleton: wrap, Icon: () => null,
      StateMessage: ({ title }) => jsx('p', { children: title }),
      Tabs: ({ className, value, options }) => jsx('div', { className, children: options.find(option => option.value === value).content }),
      SegmentedControl: ({ label }) => jsx('div', { role: 'radiogroup', 'aria-label': label }),
      FinancialTable: ({ label, rows, columns }) => jsx('table', { 'aria-label': label, children: jsxs('tbody', { children: [jsx('tr', { children: columns.map(c => jsx('th', { children: c.header }, c.key)) }), ...rows.map((row, index) => jsx('tr', { children: columns.map(c => jsx('td', { children: c.render(row) }, c.key)) }, index))] }) }),
    };
    throw Error(name);
  } });
  return renderToStaticMarkup(jsx(compiled.exports.default, { assetId: 'test' }));
}
const filing = (index, form = '10-K') => ({ form, filingDate: '2024-02-01', reportDate: '2023-12-31', accession: `0000000001-24-${String(index).padStart(6, '0')}`, documentUrl: `https://www.sec.gov/Archives/edgar/data/1/000000000124${String(index).padStart(6, '0')}/report.htm` });
const response = filings => ({ status: 'available', issuer: { registrant: { cik: '0000000001', name: 'Test' } }, filings });
test('filings render pending, unavailable, stale and empty states', () => {
  assert.match(render(response({ status: 'pending' }), 'filings'), /being prepared/i);
  assert.match(render(response({ status: 'unavailable' }), 'filings'), /unavailable/i);
  assert.match(render(response({ status: 'stale', data: [] }), 'filings'), /outdated/i);
  assert.match(render(response({ status: 'available', data: [] }), 'filings'), /No corporate filings/i);
});
test('filings filter, paging and canonical links render', () => {
  const rows = Array.from({ length: 26 }, (_, i) => filing(i));
  const html = render(response({ status: 'available', data: rows }), 'filings');
  assert.match(html, /Load more/i); assert.match(html, /sec\.gov\/Archives/);
  assert.doesNotMatch(render(response({ status: 'available', data: rows }), 'filings', 'quarterly'), /report\.htm/);
  assert.doesNotMatch(render(response({ status: 'available', data: rows }), 'filings', 'all', 50), /Load more/i);
});
test('overview and matrix use the latest shared period and expose payload values and sources', () => {
  const period = end => ({ kind: 'annual', start: `${Number(end.slice(0,4))-1}-01-01`, end, fiscalYearEnd: end, fiscalLabel: end.slice(0,4), quarter: null });
  const nodes = [
    { id: 'revenue', period: period('2023-12-31'), value: 123456789, status: 'reported', unit: 'USD', formulaId: 0, sources: [0], inputs: [] },
    { id: 'revenue', period: period('2024-12-31'), value: 234567890, status: 'reported', unit: 'USD', formulaId: 0, sources: [0], inputs: [] },
    { id: 'netIncome', period: period('2023-12-31'), value: 987654321, status: 'reported', unit: 'USD', formulaId: 0, sources: [], inputs: [] },
  ];
  const compact = { annual: { revenue: [0, 1], netIncome: [2] }, quarterly: {}, ttm: {}, nodes, sources: [{ concept: 'Revenue', observation: { accn: filing(0).accession } }], formulas: ['reported'], metadata: {}, fetchedAt: '2025-01-01T00:00:00Z' };
  const html = render({ ...response({ status: 'available', data: [filing(0)] }), fundamentals: { status: 'available', data: compact } });
  assert.match(html, /234567890 USD/);
  assert.match(html, /2024/);
  assert.match(html, /0000000001-24-000000/);
  assert.match(html, /sec\.gov\/Archives/);
  assert.match(html, /popover="auto"/);
  assert.match(html, /popovertarget="evidence-/i);
  assert.match(html, /class="detail-financials-metric"/);
  assert.match(html, /role="dialog"/);
  assert.match(html, /View evidence/);
  assert.match(html, /Payload value/);
  assert.match(html, /Close evidence/);
  const overview = html.match(/<dl class="detail-financials__overview">.*?<\/dl>/u)[0];
  assert.match(overview, /<dt>Revenue<\/dt><dd>\$234\.57M<\/dd>/u);
  assert.match(overview, /<dt>Net income<\/dt><dd>.*?Not reported/u);
  assert.doesNotMatch(overview, /987/);
  assert.match(html, /<h2>Test<\/h2>.*?Source: SEC EDGAR.*?class="detail-financials__tabs"/u);
  assert.match(html, /<section class="detail-financials__summary" aria-label="Key metrics">.*?<h3>Key metrics<\/h3>.*?aria-label="Period".*?<dl.*?Latest period 2024.*?<\/section>/u);
  assert.match(html, /<section class="detail-financials__chartSection" aria-label="Historical trend">.*?aria-label="Category".*?<label[^>]*><span[^>]*>Metric<\/span>.*?<select><option value="revenue" selected="">Revenue<\/option>.*?<\/label>/u);
});
test('partial research keeps the reporting period and an available trend without empty key metrics', () => {
  const compact = {
    annual: { assets: [0] }, quarterly: {}, ttm: {},
    nodes: [{
      id: 'assets', period: { kind: 'annual', end: '2024-12-31', fiscalLabel: 'FY2024' },
      value: 100000000, status: 'reported', unit: 'USD', formulaId: 0, sources: [], inputs: [],
    }],
    sources: [], formulas: ['reported'], metadata: {},
  };
  const html = render({ ...response(null), fundamentals: { status: 'available', data: compact } });
  assert.match(html, /<section class="detail-financials__summary" aria-label="Key metrics">.*?aria-label="Period".*?Latest period FY2024.*?<\/section>/u);
  assert.doesNotMatch(html, /<dl class="detail-financials__overview"/u);
  assert.match(html, /<select><option value="assets" selected="">Assets<\/option><\/select>/u);
});
test('fundamentals cache keeps stale-time refetching enabled', async () => {
  const { fundamentalsOptions } = await import('../lib/data/fundamentals.mts');
  const options = fundamentalsOptions('test');
  assert.equal(options.refetchOnMount, undefined);
  assert.equal(options.staleTime, 60_000);
  assert.doesNotMatch(readFileSync(new URL('../app/broker/asset-financials.tsx', import.meta.url), 'utf8'), /refetchOnMount\s*:\s*false/);
});
test('research explains unavailable evidence and hides quarantined filings', () => {
  assert.match(render({status:'unsupported',reason:'unsupported_unit',issuer:{profile:'specialized'}}), /supported unit or currency/i);
  assert.match(render({status:'unsupported',reason:'fund_profile'}), /funds are not supported/i);
  assert.match(render({status:'pending',issuer:{profile:'unknown'}}), /not enough evidence/i);
  assert.match(render({status:'unavailable',reason:'issuer_unmapped'}), /could not verify/i);
  const quarantined={status:'unavailable',reason:'security_identity_unverified'};
  assert.match(render(quarantined,'filings'), /unavailable/i);
  assert.doesNotMatch(render(quarantined,'filings'), /sec\.gov/);
});
test('research tables keep page width stable and the pinned metric column compact', () => {
  const css = readFileSync(new URL('../app/broker/broker.css', import.meta.url), 'utf8');
  const rule = name => css.match(new RegExp(`\\.${name} \\{[^}]*\\}`))[0];
  // A wrapping column flex container sizes its children to max-content; the
  // chart-values disclosure then widened the mobile layout viewport instead of
  // scrolling locally.
  assert.match(rule('detail-financials__chartSection'), /flex-wrap:\s*nowrap/);
  assert.match(rule('detail-financials__controls'), /flex-wrap:\s*wrap/);
  assert.match(rule('detail-financials-metric'), /display:\s*inline-block/);
  const compact = css.slice(css.indexOf('Compact Research tables'));
  assert.match(compact, /max-width:\s*min\(38vw, 144px\)/);
  assert.match(compact, /white-space:\s*normal/);
});
