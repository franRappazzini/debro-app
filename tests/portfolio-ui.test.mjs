import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import { jsx, jsxs, Fragment } from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import { getI18n } from "../lib/i18n/index.mts";
import { estimatedTotal, estimatedValue, portfolioState } from "../lib/portfolio/view.mts";
import { sortFinancialRows } from "../app/design-preview/table-data.mts";
const source = ts.transpileModule(readFileSync(new URL("../app/design-preview/portfolio-table.tsx", import.meta.url), "utf8"), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS } }).outputText;
function render(query, quotes = new Map()) {
  const compiled = { exports: {} }, tables = [], refreshes = [];
  vm.runInNewContext(source, {
    exports: compiled.exports, module: compiled,
    require: name => {
      if (name === "react") return { useState: value => [value, () => {}], useEffect: () => {} };
      if (name === "react/jsx-runtime") return { jsx, jsxs, Fragment };
      if (name === "@tanstack/react-query") return { useQuery: () => ({ refetch: () => refreshes.push(true), ...query }) };
      if (name.includes("i18n")) return { getI18n };
      if (name.includes("data/portfolio")) return { portfolioOptions: {} };
      if (name.includes("portfolio/view")) return { estimatedTotal, estimatedValue, portfolioState };
      if (name === "./table-data.mts") return { sortFinancialRows };
      if (name === "./reference-prices") return { useReferencePrices: () => quotes };
      if (name === "./financial-table") return { default: props => { tables.push(props); return jsx("table", { children: props.rows.map(row => jsx("tr", { children: jsx("td", { children: row.quantity }) }, row.asset.id)) }); } };
      if (name === "./icons") return { default: () => null };
      throw Error(name);
    },
  });
  return { html: renderToStaticMarkup(jsx(compiled.exports.default, {})), tables };
}
const empty = { walletCount: 1, positions: [], fetchedAt: Date.now(), cluster: "devnet", status: "fresh" };
test("real Portfolio renders empty and no-wallet states without illustrative rows or totals", () => {
  const result = render({ data: empty });
  assert.match(result.html, /No xStock holdings yet/u); assert.doesNotMatch(result.html, /<table|\$|AAPL|NVDA|TSLA/u);
  assert.match(render({ data: { ...empty, walletCount: 0 } }).html, /No Solana wallet associated/u);
  assert.match(render({}).html, /Reading your Devnet portfolio/u);
  assert.match(render({ isError: true }).html, /Portfolio unavailable/u);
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
