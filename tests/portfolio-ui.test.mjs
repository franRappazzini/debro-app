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
import { compileReferencePrices } from "./fixtures/price-ui.mjs";
const { exports: priceViews } = compileReferencePrices(null, () => 0);
function viewOf(value) {
  if (value !== null && typeof value === "object") return value;
  return { priceUsd: value, freshness: value == null ? "unavailable" : "fresh", ageMs: null, source: null };
}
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
      if (name === "./reference-prices") return {
        useReferencePrices: () => new Map([...quotes].map(([id, value]) => [id, viewOf(value).priceUsd])),
        usePriceViews: () => new Map([...quotes].map(([id, value]) => [id, viewOf(value)])),
        priceViewNote: priceViews.priceViewNote,
      };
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

test("Home uses real empty/no-wallet states without financial placeholders and preserves the Portfolio link", () => {
  const home = render({ data: empty }, new Map(), "holdings-summary").html;
  assert.match(home, /No xStock holdings yet/u);
  assert.match(home, /href="\/portfolio"/u);
  assert.doesNotMatch(home, /AAPL|NVDA|TSLA|\$|Demo|<ul/u);
  assert.match(render({ data: { ...empty, walletCount: 0 } }, new Map(), "holdings-summary").html, /No Solana wallet associated/u);
  assert.match(render({}, new Map(), "holdings-summary").html, /Reading your Devnet portfolio/u);
  assert.match(render({ isError: true }, new Map(), "holdings-summary").html, /Portfolio unavailable/u);
});
test("Home retains authorized content during refresh and shares stale/valuation behavior with Portfolio", () => {
  const asset = { id: "fixture", issuerId: "fixture", ticker: "FIX", name: "Fixture", underlying: "FIX", exchange: null, type: "stock", priceUsd: null, change: null };
  const position = { asset, rawAmount: "123456789", baseAmount: "1.23456789", uiAmount: "1.23456789", scaled: false };
  const data = { ...empty, fetchedAt: 1_000, positions: [position] }, prices = new Map([[asset.id, 10]]);
  for (const screen of ["holdings-summary", "portfolio-table"]) {
    const fresh = render({ data, isFetching: true }, prices, screen).html;
    assert.match(fresh, /\$12\.35/u); assert.match(fresh, /1\.23456789/u);
    assert.doesNotMatch(fresh, /Reading your Devnet portfolio|skeleton|Demo/u);
    for (const failed of [false, true]) {
      const stale = render({ data, isError: failed }, prices, screen, { now: failed ? 1_000 : 61_000 }).html;
      assert.match(stale, /Stale portfolio/u); assert.match(stale, /1\.23456789/u); assert.match(stale, /Value unavailable/u);
      assert.doesNotMatch(stale, /\$12\.35/u);
    }
    const scaled = render({ data: { ...data, positions: [{ ...position, scaled: true, uiAmount: "2.46913578" }] } }, prices, screen).html;
    assert.match(scaled, /2\.46913578/u); assert.match(scaled, /Value unavailable/u); assert.doesNotMatch(scaled, /\$12\.35|\$24\.69/u);
  }
});
test("Home values the whole portfolio before limiting its compact list, never an incomplete subtotal", () => {
  const positions = Array.from({ length: 6 }, (_, i) => ({ asset: { id: `fixture${i}`, ticker: `FIX${i}`, name: "Fixture", underlying: "FIX", exchange: null, type: "stock", priceUsd: null, change: null }, rawAmount: "100000000", baseAmount: "1", uiAmount: "1", scaled: false }));
  const data = { ...empty, positions }, prices = new Map(positions.map(position => [position.asset.id, 10]));
  const home = render({ data }, prices, "holdings-summary").html;
  assert.equal((home.match(/<li>/gu) ?? []).length, 5); assert.match(home, /\$60\.00/u);
  assert.match(render({ data }, prices).html, /\$60\.00/u);
  prices.delete("fixture5");
  for (const screen of ["holdings-summary", "portfolio-table"]) {
    const incomplete = render({ data }, prices, screen).html;
    assert.match(incomplete, /Value unavailable/u); assert.doesNotMatch(incomplete, /\$50\.00|\$60\.00/u);
  }
});
test("authenticated Home cannot import illustrative financial values", () => {
  const page = readFileSync(new URL("../app/(application)/(broker)/page.tsx", import.meta.url), "utf8");
  const summary = readFileSync(new URL("../app/design-preview/holdings-summary.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(page + summary, /demoHoldings|valueHoldings|brokerAssets/u);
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
test("portfolio rows carry the real stale age/source note to the table", () => {
  const asset = { id: "fixture", issuerId: "fixture", ticker: "FIX", name: "Fixture", underlying: "FIX", exchange: null, type: "stock", priceUsd: null, change: null };
  const position = { asset, rawAmount: "1000000000", baseAmount: "10", uiAmount: "10", scaled: false };
  const view = { priceUsd: 10, freshness: "stale", ageMs: 30_000, source: "stage" };
  const result = render({ data: { ...empty, positions: [position] } }, new Map([[asset.id, view]]));
  const note = result.tables[0].rows[0].priceNote;
  assert.match(note, /Stale indicative price/u);
  assert.match(note, /30 seconds ago/u);
  assert.match(note, /Source: xStocks Stage API/u);
});
