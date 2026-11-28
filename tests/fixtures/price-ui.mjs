import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { jsx, jsxs, Fragment } from 'react/jsx-runtime';
import { getI18n } from '../../lib/i18n/index.mts';
import { currentPrice, priceAgeMs, priceFreshness } from '../../lib/data/prices.mts';
import { exactQuantity } from '../../lib/portfolio/view.mts';
import { demoMarketPath } from '../../app/design-preview/demo-market.mts';
import { toggleSort } from '../../app/design-preview/table-data.mts';

function transpile(component) {
  return ts.transpileModule(readFileSync(new URL(`../../app/design-preview/${component}.tsx`, import.meta.url), 'utf8'), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  }).outputText;
}

// The component and the real price/i18n helpers are loaded together so UI tests
// exercise the actual note text and skew-adjusted age, not shape-only mocks.
export function compileReferencePrices(quote, now) {
  let ticks = 0;
  const timers = [], listeners = new Map(), compiled = { exports: {} };
  const bind = (name, callback) => listeners.set(name, callback);
  vm.runInNewContext(transpile('reference-prices'), {
    exports: compiled.exports, module: compiled,
    document: { visibilityState: 'visible', addEventListener: bind, removeEventListener: () => {} },
    window: { addEventListener: bind, removeEventListener: () => {} },
    setTimeout: (callback, delay) => { timers.push({ callback, delay }); return timers.length; },
    clearTimeout: () => {},
    require: name => {
      if (name === 'react') return { useState: () => [0, () => ticks++], useEffect: callback => callback() };
      if (name === 'react/jsx-runtime') return { jsx, jsxs, Fragment };
      if (name === '@tanstack/react-query') return { useQueries: () => [{ data: quote }], useQueryClient: () => ({}) };
      if (name.includes('data/prices')) return { priceClock: () => now(), priceOptions: () => ({}), currentPrice, priceFreshness, priceAgeMs };
      if (name.includes('i18n')) return { getI18n };
      throw Error(name);
    },
  });
  return { exports: compiled.exports, timers, listeners, ticks: () => ticks };
}

export function compileFinancialTable() {
  const compiled = { exports: {} };
  vm.runInNewContext(transpile('financial-table'), {
    exports: compiled.exports, module: compiled,
    require: name => {
      if (name === 'react/jsx-runtime') return { jsx, jsxs, Fragment };
      if (name === 'next/link') return { default: props => jsx('a', props) };
      if (name === 'next/navigation') return { useRouter: () => ({ push: () => {} }) };
      if (name.includes('i18n')) return { getI18n };
      if (name === './demo-market-identity') return { default: () => null };
      if (name === './demo-market.mts') return { demoMarketPath };
      if (name === './asset-identity') return { default: ({ asset }) => jsx('span', { children: asset.ticker }) };
      if (name.includes('portfolio/view')) return { exactQuantity };
      if (name === './table-data.mts') return { toggleSort };
      throw Error(name);
    },
  });
  return compiled.exports;
}
