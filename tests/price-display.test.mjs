import assert from 'node:assert/strict';
import test from 'node:test';
import { jsx } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import { compileFinancialTable, compileReferencePrices } from './fixtures/price-ui.mjs';

const asset = { id: 'aaplx', issuerId: 'issuer', ticker: 'AAPLx', mint: 'exact' };
const sort = { key: 'asset', direction: 'ascending' };

// `offset` moves the server's checkedAt relative to the device clock; the
// client-facing deadlines remain anchored to the device's request time.
function quoteFor(now, { offset = 0, ageMs = 30_000, source = 'stage' } = {}) {
  const checkedAt = now + offset;
  return { ...asset, priceUsd: 100, receivedAt: checkedAt - ageMs,
    expiresAt: now + Math.max(0, 30_000 - ageMs),
    staleUntil: now + Math.max(0, 300_000 - ageMs), source };
}
function expectFullStaleNote(note) {
  assert.match(note, /Stale indicative price/u);
  assert.match(note, /\d+ seconds? ago/u);
  assert.match(note, /Source: xStocks Stage API/u);
}

test('the real price hook schedules exact expiry, labels stale age/source and drops the quote at the stale deadline', () => {
  let now = 1_000;
  const quote = quoteFor(now, { ageMs: 29_750 });
  const { exports: module, timers, listeners, ticks } = compileReferencePrices(quote, () => now);
  const first = module.usePriceViews([asset]).get(asset.id);
  assert.equal(first.priceUsd, 100);
  assert.equal(first.freshness, 'fresh');
  assert.equal(first.ageMs, 29_750);
  assert.equal(timers[0].delay, 250, 'the fresh cutoff must not wait for a polling tick');
  assert.equal(module.priceViewNote(first), undefined);
  assert.equal(ticks(), 0);

  now = 1_250;
  timers[0].callback();
  const stale = module.usePriceViews([asset]).get(asset.id);
  assert.equal(stale.priceUsd, 100);
  assert.equal(stale.freshness, 'stale');
  assert.equal(stale.ageMs, 30_000);
  const note = module.priceViewNote(stale);
  expectFullStaleNote(note);
  assert.match(note, /30 seconds ago/u, 'displayed age must come from the skew-adjusted window');

  const annotation = module.PriceAnnotation({ view: stale });
  assert.equal(annotation.type, 'span');
  assert.equal(annotation.props.children, note);
  const detail = renderToStaticMarkup(jsx(module.default, { asset }));
  assert.match(detail, /Stale indicative price/u);
  assert.match(detail, /30 seconds ago/u);
  assert.match(detail, /Source: xStocks Stage API/u);

  assert.equal(timers[1].delay, 270_000, 'the stale display deadline must be scheduled separately');
  now = 271_250;
  timers[1].callback();
  assert.equal(ticks(), 2);
  const expired = module.usePriceViews([asset]).get(asset.id);
  assert.equal(expired.priceUsd, null);
  assert.equal(expired.freshness, 'unavailable');
  assert.equal(module.priceViewNote(expired), undefined);
  listeners.get('focus')();
  listeners.get('visibilitychange')();
  assert.equal(ticks(), 4);
});

test('displayed age ignores a device clock ahead of or behind the server by ten minutes', () => {
  for (const offset of [-600_000, 600_000]) {
    const now = 1_000_000;
    const quote = quoteFor(now, { offset, ageMs: 30_000 });
    const { exports: module } = compileReferencePrices(quote, () => now);
    const view = module.usePriceViews([asset]).get(asset.id);
    assert.equal(view.freshness, 'stale');
    assert.equal(view.ageMs, 30_000);
    const note = module.priceViewNote(view);
    expectFullStaleNote(note);
    assert.match(note, /· 30 seconds ago ·/u);
    assert.doesNotMatch(note, /· (?:0 seconds|10 minutes|11 minutes) ago ·/u);
  }
});

test('the real financial table renders stale age and source beside the price', () => {
  const now = 1_000_000;
  const quote = quoteFor(now, { ageMs: 30_000 });
  const { exports: priceModule } = compileReferencePrices(quote, () => now);
  const view = priceModule.usePriceViews([asset]).get(asset.id);
  const row = { asset: { ...asset, name: 'Apple', underlying: 'AAPL', exchange: 'NASDAQ',
    type: 'stock', priceUsd: view.priceUsd, change: null }, priceNote: priceModule.priceViewNote(view) };
  const table = renderToStaticMarkup(jsx(compileFinancialTable().default, {
    rows: [row], mode: 'portfolio', sort, onSort: () => {},
  }));
  assert.match(table, /broker-priceNote/u);
  assert.match(table, /\$100/u);
  expectFullStaleNote(table);
  assert.match(table, /30 seconds ago/u);
});

test('an unobserved asset stays unavailable and produces no stale note', () => {
  const { exports: module } = compileReferencePrices(null, () => 1_000);
  const view = module.usePriceViews([asset]).get(asset.id);
  assert.equal(view.priceUsd, null);
  assert.equal(view.freshness, 'unavailable');
  assert.equal(view.ageMs, null);
  assert.equal(module.priceViewNote(view), undefined);
});

test('the numeric compatibility hook derives the same bounded price', () => {
  let now = 1_000;
  const quote = quoteFor(now, { ageMs: 29_750 });
  const { exports: module } = compileReferencePrices(quote, () => now);
  assert.equal(module.useReferencePrices([asset]).get(asset.id), 100);
  now = 271_250;
  assert.equal(module.useReferencePrices([asset]).get(asset.id), null);
});
