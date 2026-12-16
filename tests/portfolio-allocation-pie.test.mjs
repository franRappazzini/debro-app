import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import vm from "node:vm";
import ts from "typescript";
import { jsx, jsxs, Fragment } from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import { getI18n } from "../lib/i18n/index.mts";
import { allocationSlices } from "../app/broker/portfolio/allocation-view.mts";
import { investedView } from "../app/broker/home/home-view.mts";

const files = {
  "allocation-pie": "../app/broker/portfolio/allocation-pie.tsx",
  "allocation-panel": "../app/broker/portfolio/allocation-panel.tsx",
};

const modules = new Map();
let chartProps = null;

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
      if (id === "@/components/ui/Skeleton") {
        return { __esModule: true, default: (props) => jsx("span", { className: "ds-skeleton", ...props }) };
      }
      if (id === "next/dynamic") {
        return {
          __esModule: true,
          default: () => (props) => {
            chartProps = props;
            return jsx("span", { "data-chart": "lazy" });
          },
        };
      }
      if (id === "./allocation-view.mts") return { __esModule: true, allocationSlices };
      if (id === "./allocation-pie") return load("allocation-pie");
      throw new Error(`Unresolved module in allocation pie test: ${id}`);
    },
  });
  return compiled.exports;
}

function renderPie(segments) {
  chartProps = null;
  return renderToStaticMarkup(jsx(load("allocation-pie").default, { segments }));
}

function renderPanel(segments) {
  return renderToStaticMarkup(jsx(load("allocation-panel").default, { segments }));
}

test("two-class allocation feeds proportional shares to Recharts and keeps a labelled legend", () => {
  const html = renderPie([
    { category: "stock", percentage: 75 },
    { category: "etf", percentage: 25 },
  ]);
  assert.equal(chartProps.label, "Asset allocation: Stocks 75%, ETFs 25%");
  assert.deepEqual(chartProps.data.map((datum) => datum.share), [0.75, 0.25]);
  assert.deepEqual(chartProps.data.map((datum) => datum.label), ["Stocks", "ETFs"]);
  assert.deepEqual(chartProps.data.map((datum) => datum.percent), ["75%", "25%"]);
  assert.match(html, />Stocks</u);
  assert.match(html, />ETFs</u);
  assert.match(html, />75%</u);
  assert.match(html, />25%</u);
  assert.match(html, /class="portfolio-allocation__legend"/u);
});

test("a single class is one 100% segment and a zero-valued neighbour is dropped", () => {
  const html = renderPie([{ category: "stock", percentage: 100 }]);
  assert.equal(chartProps.data.length, 1);
  assert.equal(chartProps.data[0].share, 1);
  assert.equal(chartProps.label, "Asset allocation: Stocks 100%");
  assert.match(html, />100%</u);
});

test("shares are normalized to the supplied total so percentages never mislead", () => {
  renderPie([
    { category: "stock", percentage: 30 },
    { category: "etf", percentage: 60 },
  ]);
  assert.equal(chartProps.data[0].share, 1 / 3);
  assert.equal(chartProps.data[1].share, 2 / 3);
  assert.equal(chartProps.label, "Asset allocation: Stocks 33%, ETFs 67%");
  assert.deepEqual(chartProps.data.map((datum) => datum.percent), ["33.3%", "66.7%"]);
});

test("empty, zero, negative and non-finite segments render no chart", () => {
  for (const segments of [
    [],
    [{ category: "stock", percentage: 0 }],
    [{ category: "stock", percentage: -5 }],
    [{ category: "stock", percentage: Number.NaN }],
    [{ category: "stock", percentage: Number.POSITIVE_INFINITY }],
  ]) {
    assert.equal(renderPie(segments), "", `expected no chart for ${JSON.stringify(segments)}`);
    assert.equal(chartProps, null);
  }
});

test("the Portfolio panel keeps its heading and renders the pie instead of the Home bar", () => {
  const html = renderPanel([
    { category: "stock", percentage: 75 },
    { category: "etf", percentage: 25 },
  ]);
  assert.match(html, /portfolio-panel__title/u);
  assert.match(html, /portfolio-allocation__chart/u);
  assert.doesNotMatch(html, /home-allocation/u);
});

test("allocation slices normalize positive input and drop unusable values", () => {
  assert.deepEqual(allocationSlices([]), { total: 0, slices: [] });
  assert.deepEqual(allocationSlices([{ category: "etf", percentage: 40 }]), {
    total: 40,
    slices: [{ category: "etf", share: 1 }],
  });
  assert.deepEqual(
    allocationSlices([
      { category: "stock", percentage: 30 },
      { category: "etf", percentage: 60 },
      { category: "stock", percentage: 0 },
    ]),
    { total: 90, slices: [{ category: "stock", share: 1 / 3 }, { category: "etf", share: 2 / 3 }] },
  );
});

test("stale, unavailable and partial portfolio states never expose an allocation", () => {
  const rows = [{ asset: { type: "stock" }, value: 100 }];
  assert.equal(investedView("stale", 100, rows, null).allocation, undefined);
  assert.equal(investedView("unavailable", null, rows, null).allocation, undefined);
  assert.equal(investedView("noWallet", null, rows, null).allocation, undefined);
  assert.equal(investedView("holdings", null, rows, null).allocation, undefined);
  assert.deepEqual(investedView("holdings", 100, rows, null).allocation, [{ category: "stock", percentage: 100 }]);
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
  assert.match(block, /--ds-color-focus/u);
  assert.doesNotMatch(block, /#[0-9a-f]{3,8}\b/iu);
});

test("Recharts stays pinned and behind a lazy client boundary", () => {
  const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(manifest.dependencies.recharts, "3.11.3");

  const pie = readFileSync(new URL("../app/broker/portfolio/allocation-pie.tsx", import.meta.url), "utf8");
  assert.match(pie, /dynamic\(\(\) => import\("\.\/allocation-chart"\)/u);
  assert.match(pie, /ssr: false/u);

  const chart = readFileSync(new URL("../app/broker/portfolio/allocation-chart.tsx", import.meta.url), "utf8");
  assert.match(chart, /from "recharts"/u);
  assert.match(chart, /accessibilityLayer/u);

  // Every module that pulls in Recharts must be reached through import(), so the
  // library never ships in a route's initial bundle just because a chart exists.
  const root = new URL("../app/broker/", import.meta.url);
  const sources = readdirSync(root, { recursive: true })
    .map(String)
    .filter((file) => file.endsWith(".tsx"))
    .map((file) => ({ file, source: readFileSync(new URL(file, root), "utf8") }));
  const lazyTargets = new Set();
  for (const { file, source } of sources) {
    for (const match of source.matchAll(/import\("(\.[^"]+)"\)/gu)) {
      lazyTargets.add(normalize(join(dirname(file), match[1])));
    }
  }
  const consumers = sources.filter(({ source }) => source.includes('"recharts"'));
  assert.ok(consumers.length >= 2);
  for (const { file } of consumers) {
    assert.ok(lazyTargets.has(file.replace(/\.tsx$/u, "")), `${file} must be imported dynamically`);
  }
});

test("Home keeps its compact allocation indicator rather than a data chart", () => {
  const bar = readFileSync(new URL("../app/broker/home/allocation-bar.tsx", import.meta.url), "utf8");
  assert.match(bar, /home-allocation__bar/u);
  assert.match(bar, /width: `\$\{segment\.percentage\}%`/u);
  assert.doesNotMatch(bar, /recharts|<svg/u);
});
