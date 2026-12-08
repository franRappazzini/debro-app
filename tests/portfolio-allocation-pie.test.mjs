import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import { jsx, jsxs, Fragment } from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import { getI18n } from "../lib/i18n/index.mts";

const files = {
  "allocation-pie": "../app/broker/portfolio/allocation-pie.tsx",
  "allocation-panel": "../app/broker/portfolio/allocation-panel.tsx",
};

const modules = new Map();

function load(name) {
  if (modules.has(name)) return modules.get(name);
  const source = ts.transpileModule(readFileSync(new URL(files[name], import.meta.url), "utf8"), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const compiled = { exports: {} };
  Object.defineProperty(compiled.exports, "__esModule", { value: true });
  modules.set(name, compiled.exports);
  vm.runInNewContext(source, {
    exports: compiled.exports,
    module: compiled,
    require: (id) => {
      if (id === "react/jsx-runtime") return { jsx, jsxs, Fragment };
      if (id === "@/lib/i18n/index.mts") return { __esModule: true, getI18n };
      if (id === "@/components/ui/Surface") {
        return { __esModule: true, default: ({ children, ...rest }) => jsx("div", { ...rest, children }) };
      }
      if (id === "./allocation-pie") return load("allocation-pie");
      throw new Error(`Unresolved module in allocation pie test: ${id}`);
    },
  });
  return compiled.exports;
}

function renderPie(segments) {
  return renderToStaticMarkup(jsx(load("allocation-pie").default, { segments }));
}

function renderPanel(segments) {
  return renderToStaticMarkup(jsx(load("allocation-panel").default, { segments }));
}

test("two-class allocation renders a proportional pie with a labelled legend", () => {
  const html = renderPie([
    { category: "stock", percentage: 75 },
    { category: "etf", percentage: 25 },
  ]);
  assert.match(html, /role="img"/u);
  assert.match(html, /aria-label="Asset allocation: Stocks 75%, ETFs 25%"/u);
  assert.match(html, /<path[^>]*data-category="stock"/u);
  assert.match(html, /<path[^>]*data-category="etf"/u);
  assert.match(html, />Stocks</u);
  assert.match(html, />ETFs</u);
  assert.match(html, />75%</u);
  assert.match(html, />25%</u);
});

test("a single class renders one full circle at 100% without a stray arc", () => {
  const html = renderPie([{ category: "stock", percentage: 100 }]);
  assert.match(html, /<circle[^>]*data-category="stock"/u);
  assert.doesNotMatch(html, /<path/u);
  assert.match(html, /aria-label="Asset allocation: Stocks 100%"/u);
  assert.match(html, />100%</u);
});

test("geometry is normalized to the supplied total so percentages never mislead", () => {
  const html = renderPie([
    { category: "stock", percentage: 30 },
    { category: "etf", percentage: 60 },
  ]);
  assert.match(html, /aria-label="Asset allocation: Stocks 33%, ETFs 67%"/u);
});

test("empty and non-positive segments render no chart", () => {
  assert.equal(renderPie([]), "");
  assert.equal(renderPie([{ category: "stock", percentage: 0 }]), "");
});

test("the Portfolio panel keeps its heading and renders the pie instead of the Home bar", () => {
  const html = renderPanel([
    { category: "stock", percentage: 75 },
    { category: "etf", percentage: 25 },
  ]);
  assert.match(html, /portfolio-panel__title/u);
  assert.match(html, /portfolio-allocation__pie/u);
  assert.doesNotMatch(html, /home-allocation/u);
});

test("portfolio allocation styles use categorical tokens and wrap responsively", () => {
  const css = readFileSync(new URL("../app/broker/portfolio.css", import.meta.url), "utf8");
  const start = css.indexOf("/* Allocation panel");
  const end = css.indexOf("/* Stale warning");
  assert.ok(start >= 0 && end > start);
  const block = css.slice(start, end);
  assert.match(block, /flex-wrap: wrap/u);
  assert.match(block, /--ds-color-category-stock/u);
  assert.match(block, /--ds-color-category-etf/u);
  assert.match(block, /width: 112px/u);
  assert.doesNotMatch(block, /#[0-9a-f]{3,8}\b/iu);
});
