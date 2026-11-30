import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import { jsx, jsxs, Fragment } from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import { getI18n } from "../lib/i18n/index.mts";
import { estimatedTotal, estimatedValue, exactQuantity, portfolioState } from "../lib/portfolio/view.mts";
import { portfolioOptions } from "../lib/data/portfolio.mts";
import { sortFinancialRows } from "../app/design-preview/table-data.mts";
function render(query, quotes = new Map(), screen = "portfolio-table", { now = 0, limit = 5 } = {}) {
  const tables = [], refreshes = [];
  function load(component) {
    const source = ts.transpileModule(readFileSync(new URL(`../app/design-preview/${component}.tsx`, import.meta.url), "utf8"), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS } }).outputText;
    const compiled = { exports: {} };
    vm.runInNewContext(source, {
    exports: compiled.exports, module: compiled,
    require: name => {
      if (name === "react") return { useState: value => [value === 0 ? now : value, () => {}], useEffect: () => {} };
      if (name === "react/jsx-runtime") return { jsx, jsxs, Fragment };
      if (name === "@tanstack/react-query") return { useQuery: options => { assert.equal(options, portfolioOptions); return { refetch: () => refreshes.push(true), ...query }; } };
      if (name.includes("i18n")) return { getI18n };
      if (name.includes("data/portfolio")) return { portfolioOptions };
      if (name.includes("portfolio/view")) return { estimatedTotal, estimatedValue, exactQuantity, portfolioState };
      if (name === "./portfolio-query") return load("portfolio-query");
      if (name === "./holdings-value") return load("holdings-value");
      if (name === "next/link") return { default: props => jsx("a", props) };
      if (name === "./asset-identity") return { default: ({ asset }) => jsx("span", { children: asset.ticker }) };
      if (name === "./table-data.mts") return { sortFinancialRows };
      if (name === "./reference-prices") return { useReferencePrices: () => quotes };
      if (name === "./financial-table") return { default: props => { tables.push(props); return jsx("table", { children: props.rows.map(row => jsx("tr", { children: jsx("td", { children: row.quantity }) }, row.asset.id)) }); } };
      if (name === "./icons") return { default: () => null };
      throw Error(name);
    },
  });
    return compiled.exports;
  }
  return { html: renderToStaticMarkup(jsx(load(screen).default, { limit })), tables };
}
const empty = { walletCount: 1, positions: [], fetchedAt: Date.now(), cluster: "devnet", status: "fresh" };
test("real Portfolio renders empty and no-wallet states without illustrative rows or totals", () => {
  const result = render({ data: empty });
  assert.match(result.html, /No xStock holdings yet/u); assert.doesNotMatch(result.html, /<table|\$|AAPL|NVDA|TSLA/u);
  assert.match(render({ data: { ...empty, walletCount: 0 } }).html, /No Solana wallet associated/u);
  assert.match(render({}).html, /Reading your Devnet portfolio/u);
  assert.match(render({ isError: true }).html, /Portfolio unavailable/u);
});
test("Home composition is documented by its own focused suite, not this Portfolio suite", () => {
  // Home was redesigned in its own milestone; this suite now covers Portfolio only.
  assert.throws(() => readFileSync(new URL("../app/design-preview/holdings-summary.tsx", import.meta.url), "utf8"), { code: "ENOENT" });
});
test("Portfolio retains authorized content during refresh and shows stale/valuation behavior", () => {
  const asset = { id: "fixture", issuerId: "fixture", ticker: "FIX", name: "Fixture", underlying: "FIX", exchange: null, type: "stock", priceUsd: null, change: null };
  const position = { asset, rawAmount: "123456789", baseAmount: "1.23456789", uiAmount: "1.23456789", scaled: false };
  const data = { ...empty, fetchedAt: 1_000, positions: [position] }, prices = new Map([[asset.id, 10]]);
  const fresh = render({ data, isFetching: true }, prices).html;
  assert.match(fresh, /\$12\.35/u); assert.match(fresh, /1\.23456789/u);
  assert.doesNotMatch(fresh, /Reading your Devnet portfolio|skeleton|Demo/u);
  for (const failed of [false, true]) {
    const stale = render({ data, isError: failed }, prices, "portfolio-table", { now: failed ? 1_000 : 61_000 }).html;
    assert.match(stale, /Stale portfolio/u); assert.match(stale, /1\.23456789/u); assert.match(stale, /Value unavailable/u);
    assert.doesNotMatch(stale, /\$12\.35/u);
  }
  const scaled = render({ data: { ...data, positions: [{ ...position, scaled: true, uiAmount: "2.46913578" }] } }, prices).html;
  assert.match(scaled, /2\.46913578/u); assert.match(scaled, /Value unavailable/u); assert.doesNotMatch(scaled, /\$12\.35|\$24\.69/u);
});
test("Portfolio values every position and withholds an incomplete subtotal", () => {
  const positions = Array.from({ length: 6 }, (_, i) => ({ asset: { id: `fixture${i}`, ticker: `FIX${i}`, name: "Fixture", underlying: "FIX", exchange: null, type: "stock", priceUsd: null, change: null }, rawAmount: "100000000", baseAmount: "1", uiAmount: "1", scaled: false }));
  const data = { ...empty, positions }, prices = new Map(positions.map(position => [position.asset.id, 10]));
  assert.match(render({ data }, prices).html, /\$60\.00/u);
  prices.delete("fixture5");
  const incomplete = render({ data }, prices).html;
  assert.match(incomplete, /Value unavailable/u); assert.doesNotMatch(incomplete, /\$50\.00|\$60\.00/u);
});
test("background refresh keeps the real empty state; failed refresh labels retained data stale", () => {
  const loading = render({ data: empty, isFetching: true }).html;
  assert.match(loading, /No xStock holdings yet/u); assert.doesNotMatch(loading, /Reading your Devnet portfolio|skeleton/u);
  const stale = render({ data: empty, isError: true }).html;
  assert.match(stale, /Stale portfolio/u); assert.match(stale, /No xStock holdings yet/u);
});
test("fixture positive and scaled quantities reach the table exactly; incompatible estimates remain unavailable", () => {
  const asset = { id: "fixture", issuerId: "fixture", ticker: "FIX", name: "Fixture", underlying: "FIX", exchange: null, type: "stock", priceUsd: null, change: null };
  const position = { asset, rawAmount: "123456789", baseAmount: "1.23456789", uiAmount: "2.46913578", scaled: true };
  const result = render({ data: { ...empty, positions: [position] } }, new Map([[asset.id, 10]]));
  assert.equal(result.tables[0].rows[0].quantity, "2.46913578"); assert.equal(result.tables[0].rows[0].value, null);
  assert.match(result.html, /Value unavailable/u); assert.doesNotMatch(result.html, /\$24\.69/u);
  const compatible = render({ data: { ...empty, positions: [{ ...position, scaled: false, uiAmount: position.baseAmount }] } }, new Map([[asset.id, 10]]));
  assert.match(compatible.html, /\$12\.35/u);
  const stale = render({ data: { ...empty, positions: [position] }, isError: true }, new Map([[asset.id, 10]]));
  assert.equal(stale.tables[0].rows[0].value, null);
});
