import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import { jsx, jsxs, Fragment } from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import { getI18n } from "../lib/i18n/index.mts";
import { exactQuantity } from "../lib/portfolio/view.mts";
import * as marketPresentation from "../app/broker/market-presentation.mts";

const modules = new Map();
const files = {
  "portfolio-columns": "../app/broker/portfolio-columns.tsx",
  "market-change": "../app/broker/market-change.tsx",
  "financial-change": "../app/broker/financial-change.tsx",
};

function load(name) {
  if (modules.has(name)) return modules.get(name);
  const source = ts.transpileModule(readFileSync(new URL(files[name], import.meta.url), "utf8"), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  const compiled = { exports: {} };
  Object.defineProperty(compiled.exports, "__esModule", { value: true });
  modules.set(name, compiled.exports);
  vm.runInNewContext(source, {
    exports: compiled.exports,
    module: compiled,
    console,
    require: (id) => {
      if (id === "react/jsx-runtime") return { jsx, jsxs, Fragment };
      if (id === "next/link") return { __esModule: true, default: ({ href, children, ...rest }) => jsx("a", { href, ...rest, children }) };
      if (id === "@/lib/i18n/index.mts") return { __esModule: true, getI18n };
      if (id === "./asset-identity") return { __esModule: true, default: ({ asset }) => jsx("span", { children: asset.ticker }) };
      if (id === "@/lib/portfolio/view.mts") return { __esModule: true, exactQuantity };
      if (id === "./token-account-links") return { __esModule: true, default: () => null };
      if (id === "./market-change") return load("market-change");
      if (id === "./financial-change") return load("financial-change");
      if (id === "./performance-value") return { __esModule: true,
        PerformanceValue: ({ value }) => value === null ? jsx("span", { children: "P&L unavailable" }) : jsx("span", { children: value }),
        AverageBuyValue: ({ value, labelled = true }) => value === null ? null : jsx("span", { children: labelled ? `Avg ${value}` : value }),
        PerformanceReasonHint: ({ reasons }) => reasons.length === 0 ? null : jsxs("details", { children: [
          jsx("summary", { children: "Why?" }),
          jsx("ul", { children: reasons.map(({ label, reason }) => jsx("li", { children: `${label}: ${reason}` }, `${label}:${reason}`)) }),
        ] }) };
      if (id === "./market-presentation.mts") return { __esModule: true, ...marketPresentation };
      throw new Error(`Unresolved module in Portfolio price render test: ${id}`);
    },
  });
  return compiled.exports;
}

function priceCell(row) {
  const column = load("portfolio-columns").createPortfolioColumns("mainnet").find((candidate) => candidate.key === "price");
  return renderToStaticMarkup(column.render(row));
}

test("Portfolio price keeps the valuation figure and adds the 24h market change underneath", () => {
  const html = priceCell({ asset: { priceUsd: 150 }, change: { value: "1.5", reference: false, aggregate: false, stale: false } });
  assert.match(html, /\$150\.00/u);
  assert.match(html, /data-tone="positive">\+1\.50%/u);
  assert.match(html, /24-hour change/u);
  assert.match(html, /class="portfolio-price"/u);
});

test("Portfolio price identifies separate-basis, aggregate and stale changes", () => {
  const html = priceCell({ asset: { priceUsd: 500 }, change: { value: "-2", reference: true, aggregate: true, stale: true } });
  assert.match(html, /\$500\.00/u);
  assert.match(html, /data-tone="negative">-2\.00%/u);
  assert.match(html, /24-hour market change/u);
  assert.match(html, /RWA aggregate/u);
  assert.match(html, /Some market data may be stale/u);
});

test("Portfolio price keeps missing values as muted em dashes, never a fabricated zero", () => {
  const missingChange = priceCell({ asset: { priceUsd: 10 }, change: null });
  assert.match(missingChange, /\$10\.00/u);
  assert.match(missingChange, /market-change-unavailable/u);
  assert.doesNotMatch(missingChange, /0\.00%/u);
  const missingPrice = priceCell({ asset: { priceUsd: null }, change: { value: "1", reference: true, aggregate: false, stale: false } });
  assert.match(missingPrice, /Price unavailable/u);
  assert.doesNotMatch(missingPrice, /\+1\.00%/u);
});

test("Portfolio price marks a retained last-known valuation without hiding the figure", () => {
  const html = priceCell({ asset: { priceUsd: 150 }, valuationStale: true, change: null });
  assert.match(html, /\$150\.00/u);
  assert.match(html, /data-stale="true"/u);
  assert.match(html, /Last known valuation/u);
});

test("Portfolio keeps its geometry, adds P&L only on Mainnet and no standalone change column", () => {
  const columns = load("portfolio-columns").createPortfolioColumns("mainnet");
  assert.deepEqual(Array.from(columns, (column) => column.key), ["asset", "quantity", "price", "value", "performance", "explorer"]);
  assert.equal(columns.find((column) => column.key === "price").width, "16%");
  const devnet = load("portfolio-columns").createPortfolioColumns("devnet");
  assert.deepEqual(Array.from(devnet, (column) => column.key), ["asset", "quantity", "price", "value", "explorer"]);
  assert.equal(devnet.find((column) => column.key === "price").width, "18%");
});

test("Portfolio P&L cell shows only reconciled values and a verified average buy", () => {
  const column = load("portfolio-columns").createPortfolioColumns("mainnet").find((candidate) => candidate.key === "performance");
  const html = renderToStaticMarkup(column.render({ asset: {}, performance: { mint: "mint", realizedPnlUsd: "1", unrealizedPnlUsd: "-0.25", averageBuyPriceUsd: "350.29", averageBuyReason: null, unrealizedReason: null, realizedReason: null } }));
  assert.match(html, /-0\.25/u);
  assert.match(html, /Avg buy/u);
  assert.match(html, /350\.29/u);
  const withheld = renderToStaticMarkup(column.render({ asset: {}, performance: { mint: "mint", realizedPnlUsd: null, unrealizedPnlUsd: null, averageBuyPriceUsd: null, averageBuyReason: "quantity-mismatch", unrealizedReason: "quantity-mismatch", realizedReason: "quantity-mismatch" } }));
  assert.match(withheld, /P&amp;L unavailable/u);
  assert.match(withheld, /Why\?/u);
  assert.match(withheld, /quantity-mismatch/u);
  assert.doesNotMatch(withheld, /Avg buy \$/u);
  const stale = renderToStaticMarkup(column.render({ asset: {}, performanceStale: true, performance: { mint: "mint", realizedPnlUsd: "1", unrealizedPnlUsd: "0.5", averageBuyPriceUsd: "350.29", averageBuyReason: null, unrealizedReason: null, realizedReason: null } }));
  assert.match(stale, /Last known/u);
});

test("Devnet Portfolio price stays exactly as before, without a Mainnet change line", () => {
  const column = load("portfolio-columns").createPortfolioColumns("devnet").find((candidate) => candidate.key === "price");
  const html = renderToStaticMarkup(column.render({ asset: { priceUsd: 10 }, change: { value: "1", reference: true, aggregate: false, stale: false } }));
  assert.match(html, /\$10\.00/u);
  assert.doesNotMatch(html, /market-change|1\.00%/u);
});

test("Portfolio mobile meta keeps quantity and unit price with the 24h change", () => {
  const meta = load("portfolio-columns").portfolioMobileMeta({
    asset: { priceUsd: 150 }, quantity: "12.5", network: "mainnet",
    change: { value: "-1", reference: true, aggregate: false, stale: false },
    performance: { mint: "mint", averageBuyPriceUsd: "350.29", unrealizedPnlUsd: "-0.25", realizedPnlUsd: null, averageBuyReason: null, unrealizedReason: null, realizedReason: null },
  });
  const html = renderToStaticMarkup(meta);
  assert.match(html, /12\.5 units/u);
  assert.match(html, /\$150\.00\/unit/u);
  assert.match(html, /data-tone="negative">-1\.00%/u);
  assert.match(html, /24-hour market change/u);
  assert.match(html, /-0\.25/u);
  assert.match(html, /Avg buy/u);
  assert.match(html, /350\.29/u);
});

test("mobile reasons render outside the row link so the link stays one navigation target", () => {
  const columns = load("portfolio-columns");
  const row = { asset: { priceUsd: 150 }, quantity: "1", network: "mainnet", change: null,
    performance: { mint: "mint", averageBuyPriceUsd: null, unrealizedPnlUsd: "-0.25", realizedPnlUsd: null,
      averageBuyReason: "after-sell", unrealizedReason: null, realizedReason: null } };
  const meta = renderToStaticMarkup(columns.portfolioMobileMeta(row));
  assert.doesNotMatch(meta, /<details/u);
  const reasons = renderToStaticMarkup(columns.portfolioMobileReasons(row));
  assert.match(reasons, /<details/u);
  assert.match(reasons, /Why\?/u);
});
