import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import * as React from "react";
import { jsx, jsxs, Fragment } from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import { useQuery } from "@tanstack/react-query";

// Render the actual shell without a QueryClient: the unauthenticated layout
// deliberately uses it while request-time auth and redirect handling run.
function renderBrokerShell(env, shell) {
  const file = new URL("../app/broker/broker-shell.tsx", import.meta.url);
  const source = ts.transpileModule(readFileSync(file, "utf8"), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const compiled = { exports: {} };
  vm.runInNewContext(source, { process: { env },
    exports: compiled.exports, module: compiled,
    require(id) {
      if (id === "react/jsx-runtime") return { jsx, jsxs, Fragment };
      if (id === "./market-query") return { MarketDataClock: () => { useQuery({ queryKey: ["market"], queryFn: async () => null }); return null; } };
      if (id === "@/app/auth/chain") return { useDevelopmentMainnetReads: () => false };
      if (id === "@/lib/i18n/index.mts") return { getI18n: () => ({ t: (key) => key }) };
      if (id === "@/components/shell") return shell;
      if (id === "./navigation-history") return { PreviewHistory: ({ children }) => jsx(React.Fragment, { children }) };
      throw new Error(`Unexpected shell dependency: ${id}`);
    },
  });
  return renderToStaticMarkup(jsx(compiled.exports.default, { search: null, account: null, children: "recovery" }));
}

test("unauthenticated broker shell renders without a query provider", () => {
  const html = renderBrokerShell({}, {
    ApplicationShell: ({ children }) => jsx("div", { children }),
    EnvironmentBadge: () => null,
  });
  assert.match(html, /recovery/);
});

test("Mainnet broker shell uses one header badge and drops the context strip", () => {
  const html = renderBrokerShell({ NEXT_PUBLIC_DEBRO_CANARY: "true" }, {
    ApplicationShell: ({ children, badge, notice }) => jsxs("div", { children: [
      jsx("div", { children: badge }, "badge"),
      jsx("div", { children: notice }, "notice"),
      jsx("div", { children }, "content"),
    ] }),
    EnvironmentBadge: ({ label, description }) => jsx("span", { "data-badge": label, "data-description": description }),
  });
  assert.match(html, /data-badge="environment.mainnetBeta"/);
  assert.match(html, /data-description="environment.mainnetBetaDescription"/);
  assert.doesNotMatch(html, /broker-demo/);
  assert.match(html, /recovery/);
});

test("non-Mainnet broker shell keeps the compact demo notice and no Mainnet badge", () => {
  const html = renderBrokerShell({}, {
    ApplicationShell: ({ children, badge, notice }) => jsxs("div", { children: [
      jsx("div", { children: badge }, "badge"),
      jsx("div", { children: notice }, "notice"),
      jsx("div", { children }, "content"),
    ] }),
    EnvironmentBadge: ({ label }) => jsx("span", { "data-badge": label }),
  });
  assert.doesNotMatch(html, /environment.mainnetBeta/);
  assert.doesNotMatch(html, /data-badge/);
  assert.match(html, /broker-demo/);
  assert.match(html, /broker.demo/);
});

test("market display clock is mounted only within the authenticated session boundary", () => {
  const layout = readFileSync(new URL("../app/(application)/(broker)/layout.tsx", import.meta.url), "utf8");
  const unauthenticated = layout.slice(layout.indexOf("if (!identity)"), layout.indexOf("return (", layout.indexOf("if (!identity)")));
  assert.doesNotMatch(unauthenticated, /MarketDataClock/);
  assert.match(layout, /<BrokerSession\b[^>]*>\s*<MarketDataClock\s*\/>/u);
});

test("market display clock renders within the session query provider", async () => {
  const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
  const { marketDataOptions } = await import("../lib/data/queries.mts");
  const contract = await import("../lib/market-data/contract.mts");
  const freshness = await import("../app/broker/market-freshness.mts");
  const source = ts.transpileModule(readFileSync(new URL("../app/broker/market-query.ts", import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const compiled = { exports: {} };
  vm.runInNewContext(source, { process: { env: {} },
    exports: compiled.exports, module: compiled,
    require(id) {
      if (id === "react") return React;
      if (id === "@/lib/market-data/contract.mts") return contract;
      if (id === "./market-freshness.mts") return freshness;
      if (id === "@tanstack/react-query") return { useQuery, useQueryClient: () => ({ getQueryCache: () => ({ find: () => undefined, subscribe: () => () => {} }), getQueryState: () => undefined }) };
      if (id === "@/lib/data/queries.mts") return { marketDataOptions, refreshMarketData: async () => undefined, RequestRateLimited: class extends Error {} };
      if (id === "@/lib/data/refresh-loop.mts") return { createRefreshLoop: () => ({ start() {}, stop() {}, wake() {} }) };
      throw new Error(`Unexpected market query dependency: ${id}`);
    },
  });
  const client = new QueryClient();
  assert.doesNotThrow(() => renderToStaticMarkup(jsx(QueryClientProvider, { client, children: jsx(compiled.exports.MarketDataClock, {}) })));
  client.clear();
});
