import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import { jsx, jsxs, Fragment } from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import { getI18n } from "../lib/i18n/index.mts";
import * as performance from "../lib/portfolio/performance.mts";

function load() {
  const source = ts.transpileModule(readFileSync(new URL("../app/broker/performance-value.tsx", import.meta.url), "utf8"), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  const compiled = { exports: {} };
  Object.defineProperty(compiled.exports, "__esModule", { value: true });
  vm.runInNewContext(source, {
    exports: compiled.exports, module: compiled,
    require: id => {
      if (id === "react/jsx-runtime") return { jsx, jsxs, Fragment };
      if (id === "@/lib/i18n/index.mts") return { getI18n };
      if (id === "@/lib/portfolio/performance.mts") return performance;
      if (id === "@/components/ui/FinancialText") return { __esModule: true, default: ({ children, tone, trendLabel }) => jsxs("span", {
        "data-tone": tone,
        children: [trendLabel ? jsx("span", { className: "ds-visually-hidden", children: `${trendLabel}: ` }) : null, children],
      }) };
      throw new Error(`Unresolved module in performance value test: ${id}`);
    },
  });
  return compiled.exports;
}

const { PerformanceValue, AverageBuyValue, PerformanceCoverage, PerformanceReasonHint } = load();
const render = (Component, props) => renderToStaticMarkup(jsx(Component, props));

test("P&L values keep their sign, tone and a non-zero magnitude", () => {
  const positive = render(PerformanceValue, { value: "3.973444", label: "Realized" });
  assert.match(positive, /data-tone="positive"/u);
  assert.match(positive, /\+\$3\.97/u);
  assert.match(positive, /Realized: /u);
  const negative = render(PerformanceValue, { value: "-0.013728565653", label: "Unrealized" });
  assert.match(negative, /data-tone="negative"/u);
  assert.match(negative, /-\$0\.01373/u);
  assert.match(render(PerformanceValue, { value: "0" }), /\$0\.00/u);
  const tiny = render(PerformanceValue, { value: "0.0000001" });
  assert.match(tiny, /\$0\.0000001/u);
  assert.doesNotMatch(tiny, /\$0\.00</u);
  assert.match(render(PerformanceValue, { value: "1234.567" }), /\+\$1,234\.57/u);
});

test("missing P&L is a labelled em dash, never zero", () => {
  const html = render(PerformanceValue, { value: null, label: "Unrealized" });
  assert.match(html, /—/u);
  assert.match(html, /Unrealized: P&amp;L unavailable/u);
  assert.doesNotMatch(html, /\$0/u);
});

test("average buy price is exact enough for small and large prices", () => {
  assert.match(render(AverageBuyValue, { value: "350.290848691408959664012599528" }), /\$350\.29/u);
  assert.match(render(AverageBuyValue, { value: "0.123456789" }), /\$0\.1235/u);
  assert.equal(render(AverageBuyValue, { value: null }), "");
});

test("summary coverage keeps partial sums, unknown history and known zero distinct", () => {
  const partial = render(PerformanceCoverage, { kind: "unrealized", metric: { value: "-0.06034", known: 2, expected: 4, complete: false } });
  assert.match(partial, /Partial/u);
  assert.match(partial, /2 of 4 holdings/u);
  const unknown = render(PerformanceCoverage, { kind: "realized", metric: { value: "1.25", known: 1, expected: null, complete: false } });
  assert.match(unknown, /Partial/u);
  assert.match(unknown, /coverage unknown/u);
  assert.match(unknown, /1 known/u);
  const none = render(PerformanceCoverage, { kind: "unrealized", metric: { value: null, known: 0, expected: 4, complete: false } });
  assert.match(none, /Unavailable/u);
  assert.match(none, /0 of 4 holdings/u);
  const zero = render(PerformanceCoverage, { kind: "unrealized", metric: { value: "0", known: 0, expected: 0, complete: true } });
  assert.match(zero, /No open holdings/u);
  const unverifiedZero = render(PerformanceCoverage, { kind: "unrealized", metric: { value: null, known: 0, expected: 0, complete: false } });
  assert.match(unverifiedZero, /Open holdings coverage incomplete/u);
  const singular = render(PerformanceCoverage, { kind: "unrealized", metric: { value: "1", known: 1, expected: 1, complete: true } });
  assert.match(singular, /1 of 1 holding(?!s)/u);
});

test("a withheld metric exposes its reason through a keyboard and touch accessible disclosure", () => {
  const html = render(PerformanceReasonHint, { reasons: [{ label: "Unrealized", reason: "quantity-mismatch" }] });
  assert.match(html, /<details/u);
  assert.match(html, /Why\?/u);
  assert.match(html, /Unrealized:/u);
  assert.match(html, /traded quantity differs/u);
});
