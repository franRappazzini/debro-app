import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import { jsx, jsxs, Fragment } from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import { getI18n } from "../lib/i18n/index.mts";
import { exactQuantity } from "../lib/portfolio/view.mts";

function renderPositions(mint, rows = []) {
  const source = ts.transpileModule(readFileSync(new URL("../app/design-preview/asset-activity.tsx", import.meta.url), "utf8"), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS } }).outputText;
  const compiled = { exports: {} };
  const wrapper = ({ children }) => jsx("div", { children });
  vm.runInNewContext(source, { module: compiled, exports: compiled.exports, require: name => {
    if (name === "react") return { useState: () => ["positions", () => {}] };
    if (name === "react/jsx-runtime") return { jsx, jsxs, Fragment };
    if (name === "next/link") return { default: wrapper };
    if (name === "@/lib/i18n/index.mts") return { getI18n };
    if (name === "@/lib/portfolio/view.mts") return { exactQuantity };
    if (name === "./portfolio-query") return { usePortfolio: () => ({ query: { data: { walletCount: 1 }, refetch() {} }, state: "holdings", rows }) };
    if (name === "./asset-identity") return { default: () => null };
    if (name === "@/components/ui") return { Surface: wrapper, Skeleton: wrapper, FinancialTable: wrapper, StateMessage: ({ title }) => jsx("p", { children: title }), Tabs: ({ options, value }) => options.find(option => option.value === value).content };
    throw Error(name);
  } });
  return renderToStaticMarkup(jsx(compiled.exports.default, { assetId: "asset", mint }));
}

test("positions with unverified or missing mint are unavailable, never confirmed empty", () => {
  const html = renderPositions(null);
  assert.match(html, /Holdings unavailable\./);
  assert.doesNotMatch(html, /You do not hold this asset/);
  assert.match(renderPositions("verified-mint"), /You do not hold this asset/);
});

test("tab selected fill and text meet contrast on primary light and dark surfaces", () => {
  const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
  const values = [...css.matchAll(/--ds-color-tab-selected-(bg|fg):\s*(#[\da-f]{6})/gi)].map(match => match[2]);
  assert.equal(values.length, 4);
  const luminance = hex => { const channels = hex.slice(1).match(/../g).map(v => parseInt(v, 16) / 255).map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4); return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2]; };
  const contrast = (a, b) => { const x = luminance(a), y = luminance(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  assert.ok(contrast(values[0], "#FAFAFA") >= 3);
  assert.ok(contrast(values[0], values[1]) >= 4.5);
  assert.ok(contrast(values[2], "#202228") >= 3);
  assert.ok(contrast(values[2], values[3]) >= 4.5);
});
