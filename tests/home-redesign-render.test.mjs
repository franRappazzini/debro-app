import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import * as React from "react";
import * as marketPresentation from "../app/broker/market-presentation.mts";
import { jsx, jsxs, Fragment } from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import { getI18n } from "../lib/i18n/index.mts";
import { exactQuantity } from "../lib/portfolio/view.mts";
import * as sorting from "../app/broker/sorting.mts";

const modules = new Map();

function cx(...values) {
  return values.filter(Boolean).join(" ");
}

function Link({ href, children, ...rest }) {
  return jsx("a", { href, ...rest, children });
}

function Surface({ as: Tag = "div", padding, className, bordered, children, ...rest }) {
  return jsx(Tag, {
    ...rest,
    className: cx("ds-panel", className),
    "data-padding": padding,
    "data-bordered": bordered ? "true" : undefined,
    children,
  });
}

function FinancialText({ children, variant, tone, className }) {
  return jsx("span", { className: cx("ds-financial", className), "data-variant": variant, "data-tone": tone, children });
}

function Skeleton({ width, height, className, label }) {
  return jsx("span", { className: cx("ds-skeleton", className), style: { width, height }, role: label ? "status" : undefined, "aria-label": label, "aria-hidden": label ? undefined : true });
}

function StateMessage({ kind, title, description, action }) {
  return jsx("div", {
    className: "ds-state",
    "data-kind": kind,
    role: kind === "error" ? "alert" : "status",
    children: [
      jsx("p", { className: "ds-state__title", children: title }, "title"),
      description ? jsx("p", { className: "ds-state__description", children: description }, "description") : null,
      action ? jsx("div", { className: "ds-state__action", children: action }, "action") : null,
    ],
  });
}

function Button({ children, loading, disabled, ...rest }) {
  return jsx("button", { ...rest, type: "button", disabled: disabled || loading, "data-loading": loading ? "true" : undefined, children });
}

function ShellIcon({ className }) {
  return jsx("svg", { className, "aria-hidden": "true" });
}

function AssetLogo({ name }) {
  return jsx("span", { className: "broker-assetLogo", "aria-hidden": "true", children: (name || "").trim().charAt(0).toUpperCase() });
}

const files = {
  "financial-change": "../app/broker/financial-change.tsx",
  "market-change": "../app/broker/market-change.tsx",
  "home-layout": "../app/broker/home/home-layout.tsx",
  "allocation-bar": "../app/broker/home/allocation-bar.tsx",
  "asset-row": "../app/broker/home/asset-row.tsx",
  "invested-assets-panel": "../app/broker/home/invested-assets-panel.tsx",
  "portfolio-invested-assets-panel": "../app/broker/portfolio/invested-assets-panel.tsx",
  "data-status": "../app/broker/data-status.tsx",
  "positions-panel": "../app/broker/home/positions-panel.tsx",
  "market-panel": "../app/broker/home/market-panel.tsx",
  "asset-identity": "../app/broker/asset-identity.tsx",
};

function load(name) {
  if (modules.has(name)) return modules.get(name);
  const source = ts.transpileModule(readFileSync(new URL(files[name], import.meta.url), "utf8"), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  const compiled = { exports: {} };
  Object.defineProperty(compiled.exports, "__esModule", { value: true });
  modules.set(name, compiled.exports);
  vm.runInNewContext(source, { process: { env: {} },
    exports: compiled.exports,
    module: compiled,
    require: (id) => {
      if (id === "./performance-value" || id === "../performance-value") return { __esModule: true,
        PerformanceValue: ({ value }) => value === null ? jsx("span", { children: "P&L unavailable" }) : jsx("span", { children: value }),
        PerformanceCoverage: () => null };
      if (id === "./market-presentation.mts" || id === "../market-presentation.mts") return marketPresentation;
      if (id === "./financial-change" || id === "../financial-change") return load("financial-change");
      if (id === "../wallet-session") return { WalletFunds: () => null };
      if (id === "react") return React;
      if (id === "react/jsx-runtime") return { jsx, jsxs, Fragment };
      if (id === "next/link") return { __esModule: true, default: Link };
      if (id === "@/lib/i18n/index.mts") return { __esModule: true, getI18n };
      if (id === "@/lib/portfolio/view.mts") return { __esModule: true, exactQuantity };
      if (id === "@/components/ui/FinancialText") return { __esModule: true, default: FinancialText };
      if (id === "@/components/ui/Skeleton") return { __esModule: true, default: Skeleton };
      if (id === "@/components/ui/Surface") return { __esModule: true, default: Surface };
      if (id === "@/components/ui/StateMessage") return { __esModule: true, default: StateMessage };
      if (id === "@/components/ui/Button") return { __esModule: true, default: Button };
      if (id === "@/components/shell/icon") return { __esModule: true, default: ShellIcon };
      if (id === "./allocation-bar") return load("allocation-bar");
      if (id === "../data-status" || id === "./data-status") return load("data-status");
      if (id === "./asset-row") return load("asset-row");
      if (id === "../asset-identity") return load("asset-identity");
      if (id === "../market-change") return load("market-change");
      if (id === "./asset-logo") return { __esModule: true, default: AssetLogo };
      if (id === "../sorting.mts") return { __esModule: true, ...sorting };
      throw new Error(`Unresolved module in Home render test: ${id}`);
    },
    console,
  });
  return compiled.exports;
}

function render(name, props) {
  return renderToStaticMarkup(jsx(load(name).default, props));
}

const asset = (overrides = {}) => ({
  id: "aaplx",
  issuerId: "issuer-aapl",
  ticker: "AAPLx",
  name: "Apple xStock",
  underlying: "AAPL",
  exchange: "NASDAQ",
  type: "stock",
  logo: null,
  priceUsd: null,
  change: null,
  tokenIsin: "",
  underlyingIsin: null,
  description: "",
  mint: "XDmChzKHMWhtW6vSf4NEAFV7wiVptdMJu3BEBQZV5wc",
  decimals: 8,
  tokenProgram: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
  verification: "verified",
  halted: false,
  ...overrides,
});

test("Home layout renders the compact heading and the required single-column DOM order", () => {
  const html = render("home-layout", {
    invested: jsx("div", { children: "INVESTED" }),
    positions: jsx("div", { children: "POSITIONS" }),
    market: jsx("div", { children: "MARKET" }),
  });
  assert.match(html, /<h1 class="home-heading__title">Home<\/h1>/u);
  assert.doesNotMatch(html, /Your investment overview/u);
  assert.doesNotMatch(html, /home-heading__subtitle/u);
  const invested = html.indexOf("INVESTED");
  const positions = html.indexOf("POSITIONS");
  const market = html.indexOf("MARKET");
  assert.ok(invested > -1 && positions > invested && market > positions);
  assert.match(html, /class="home-grid"/u);
  assert.match(html, /class="home-column home-column--main"/u);
  assert.match(html, /class="home-column home-column--aside"/u);
});

test("Invested assets shows $0.00 only for confirmed absence and keeps the checked timestamp", () => {
  const html = render("invested-assets-panel", { view: { kind: "empty", checkedAt: 1_000 } });
  assert.match(html, /\$0\.00/u);
  assert.match(html, /Invested assets/u);
  assert.match(html, /<h2 id="home-invested-label" class="home-panel__label">Invested assets<\/h2>/u);
  assert.match(html, /Updated: <time[^>]*>1\/1\/70, 12:00 AM UTC<\/time>/u);
  assert.doesNotMatch(html, /Invested value unavailable/u);
  assert.doesNotMatch(html, /home-allocation/u);
});

test("Invested assets renders a reliable total with a labelled allocation bar", () => {
  const html = render("invested-assets-panel", {
    view: {
      kind: "value",
      total: 123.45,
      checkedAt: 1_000,
      allocation: [
        { category: "stock", percentage: 75 },
        { category: "etf", percentage: 25 },
      ],
    },
  });
  assert.match(html, /\$123\.45/u);
  assert.match(html, /Asset allocation/u);
  assert.match(html, /data-category="stock"/u);
  assert.match(html, /data-category="etf"/u);
  assert.match(html, /Stocks/u);
  assert.match(html, /ETFs/u);
  assert.match(html, /75%|25%/u);
  assert.match(html, /USD · Indicative estimate/u);
});

test("Invested assets keeps a last-known total without a normal-state banner and discloses its age", () => {
  const html = render("invested-assets-panel", {
    view: {
      kind: "value",
      total: 123.45,
      checkedAt: 1_000,
      allocation: [{ category: "stock", percentage: 100 }],
      lastKnown: { at: 1_000 },
    },
  });
  assert.match(html, /\$123\.45/u);
  assert.match(html, /<p class="home-panel__note">Last known valuation · 1\/1\/70, 12:00 AM UTC<\/p>/u);
  assert.match(html, /Last known valuation · Market data by CoinGecko · 1\/1\/70, 12:00 AM UTC/u);
  assert.doesNotMatch(html, /Showing the last successful snapshot/u);
  assert.doesNotMatch(html, /Invested value unavailable/u);
});

test("Portfolio Invested assets keeps the total and shows the visible last-known line", () => {
  const html = render("portfolio-invested-assets-panel", {
    view: { kind: "value", total: 123.45, allocation: [{ category: "stock", percentage: 100 }], checkedAt: 1_000, lastKnown: { at: 1_000 } },
    performance: null,
  });
  assert.match(html, /\$123\.45/u);
  assert.match(html, /<p class="portfolio-panel__note">Last known valuation · 1\/1\/70, 12:00 AM UTC<\/p>/u);
  assert.doesNotMatch(html, /Showing the last successful snapshot/u);
});

test("Invested assets omits allocation when it is not reliable and never shows a partial total", () => {
  for (const view of [
    { kind: "partial", checkedAt: 1_000 },
    { kind: "stale", checkedAt: 1_000 },
    { kind: "unavailable" },
  ]) {
    const html = render("invested-assets-panel", { view });
    assert.match(html, /Invested value unavailable/u);
    assert.doesNotMatch(html, /\$/u);
    assert.doesNotMatch(html, /home-allocation/u);
  }
  assert.match(render("invested-assets-panel", { view: { kind: "stale", checkedAt: 1_000 } }), /Showing the last successful snapshot/u);
  assert.match(render("invested-assets-panel", { view: { kind: "partial", checkedAt: 1_000 } }), /Some holdings could not be valued\./u);
  // A retrieval failure reads differently from a partial valuation.
  assert.match(render("invested-assets-panel", { view: { kind: "unavailable" } }), /Your portfolio could not be loaded\./u);
  assert.doesNotMatch(render("invested-assets-panel", { view: { kind: "partial", checkedAt: 1_000 } }), /Your portfolio could not be loaded/u);
  assert.match(render("invested-assets-panel", { view: { kind: "loading" } }), /Loading your overview/u);
});

test("Positions empty state uses the approved copy, CTA and existing Portfolio link", () => {
  const html = render("positions-panel", {
    view: { kind: "empty" },
    portfolioHref: "/portfolio",
    discoverHref: "/discover",
  });
  assert.match(html, /Your positions/u);
  assert.match(html, /href="\/portfolio" class="home-panel__link">View portfolio</u);
  assert.match(html, /Start building your portfolio/u);
  assert.match(html, /Explore stocks and ETFs to discover your next investment\./u);
  assert.match(html, /href="\/discover" class="ds-button ds-button--primary ds-button--md home-empty__action">Explore assets</u);
  assert.doesNotMatch(html, /home-row/u);
});

test("Positions rows preserve identity, quantity, value and asset detail navigation", () => {
  const rows = [
    { asset: asset(), quantity: "12.5", value: 262.5 },
    { asset: asset({ id: "spyx", ticker: "SPYx", name: "S&P 500 xStock", type: "etf" }), quantity: "2", value: null },
  ];
  const html = render("positions-panel", {
    view: { kind: "rows", rows },
    portfolioHref: "/portfolio",
    discoverHref: "/discover",
  });
  assert.match(html, /href="\/assets\/aaplx"/u);
  assert.match(html, /AAPLx/u);
  assert.match(html, /Apple xStock/u);
  assert.match(html, /12\.5/u);
  assert.match(html, /\$262\.50/u);
  assert.match(html, /href="\/assets\/spyx"/u);
  assert.match(html, /data-state="unavailable"/u);
  assert.match(html, /—/u);
  // The value is never replaced with zero; the accessible description is present.
  assert.match(html, /<span class="ds-visually-hidden">Value unavailable<\/span>/u);
  assert.doesNotMatch(html, /Start building your portfolio/u);
});

test("Positions mark a retained last-known valuation once per row", () => {
  const html = render("positions-panel", {
    view: { kind: "rows", rows: [{ asset: asset({ priceUsd: 10 }), quantity: "1", value: 10, valuationLastKnown: true }] },
    mainnet: true,
    portfolioHref: "/portfolio",
    discoverHref: "/discover",
  });
  assert.match(html, /\$10\.00/u);
  assert.equal((html.match(/Last known valuation/gu) ?? []).length, 1);
});

test("Positions no-wallet state keeps the existing guidance and is distinct from empty", () => {
  const html = render("positions-panel", {
    view: { kind: "noWallet" },
    portfolioHref: "/portfolio",
    discoverHref: "/discover",
  });
  assert.match(html, /No Solana wallet associated/u);
  assert.match(html, /Your authenticated account has no associated Solana wallet to read\./u);
  assert.doesNotMatch(html, /Start building your portfolio/u);
  assert.doesNotMatch(html, /home-row/u);
});

test("Positions unavailable and loading states never masquerade as empty", () => {
  const unavailable = render("positions-panel", {
    view: { kind: "unavailable" },
    portfolioHref: "/portfolio",
    discoverHref: "/discover",
  });
  assert.match(unavailable, /Your positions are unavailable/u);
  assert.match(unavailable, /Wallet lookup or Devnet RPC could not complete/u);
  assert.doesNotMatch(unavailable, /Start building your portfolio/u);
  assert.doesNotMatch(unavailable, /home-row/u);
  assert.match(
    render("positions-panel", { view: { kind: "loading" }, portfolioHref: "/p", discoverHref: "/d" }),
    /Loading your overview/u,
  );
});

test("Positions rows show a distinct price column with the 24h market change beneath it", () => {
  const rows = [
    { asset: asset({ priceUsd: 150 }), quantity: "12.5", value: 262.5,
      change: { value: "1.5", reference: false, aggregate: false, stale: false } },
    { asset: asset({ id: "spyx", ticker: "SPYx", name: "S&P 500 xStock", type: "etf", priceUsd: 500 }), quantity: "2", value: null,
      change: { value: "-2", reference: true, aggregate: true, stale: true } },
    { asset: asset({ id: "nvdax", ticker: "NVDAx", name: "NVIDIA xStock", priceUsd: 42 }), quantity: "1", value: 42, change: null },
    { asset: asset({ id: "tslax", ticker: "TSLAx", name: "Tesla xStock", priceUsd: null }), quantity: "1", value: 1, change: null },
  ];
  const html = render("positions-panel", {
    view: { kind: "rows", rows },
    mainnet: true,
    portfolioHref: "/portfolio",
    discoverHref: "/discover",
  });
  // The price is its own column; quantity and market value are retained.
  assert.match(html, /data-variant="position"/u);
  assert.match(html, /\$150\.00/u);
  assert.match(html, /data-tone="positive">\+1\.50%/u);
  assert.match(html, /12\.5/u);
  assert.match(html, /\$262\.50/u);
  // Separate-basis, aggregate and stale changes are identified, never
  // presented as personal performance.
  assert.match(html, /data-tone="negative">-2\.00%/u);
  assert.match(html, /24-hour market change/u);
  assert.match(html, /RWA aggregate/u);
  assert.match(html, /Some market data may be stale/u);
  // Missing price/change is a muted em dash, never a fabricated zero.
  assert.match(html, /data-state="unavailable"/u);
  assert.match(html, /market-change-unavailable/u);
  assert.doesNotMatch(html, /0\.00%/u);
  // Devnet presentation is unchanged: no Mainnet price/change column.
  const devnet = render("positions-panel", { view: { kind: "rows", rows }, portfolioHref: "/p", discoverHref: "/d" });
  assert.doesNotMatch(devnet, /home-row__price|data-variant="position"/u);
});

test("Market panel renders deterministic rows, links, footer and the reference-price disclosure", () => {
  const rows = [
    { asset: asset(), priceUsd: 353.085 },
    { asset: asset({ id: "spyx", ticker: "SPYx", name: "S&P 500 xStock", type: "etf" }), priceUsd: null },
  ];
  const html = render("market-panel", {
    rows,
    status: "fresh",
    onRefresh: () => {},
    refreshing: false,
    discoverHref: "/discover",
  });
  assert.match(html, /Explore the market/u);
  assert.doesNotMatch(html, /Stocks and ETFs/u);
  assert.doesNotMatch(html, /home-panel__subtitle/u);
  assert.match(html, /href="\/assets\/aaplx\?network=mainnet"/u);
  assert.match(html, /href="\/assets\/spyx\?network=mainnet"/u);
  assert.match(html, /\$353\.09/u);
  assert.match(html, /data-state="unavailable"/u);
  assert.match(html, /<span class="ds-visually-hidden">Price unavailable<\/span>/u);
  assert.match(html, /href="\/discover" class="home-panel__link home-panel__discover">Discover all assets/u);
  assert.match(html, /<summary class="home-disclosure__summary">Price information<\/summary>/u);
  assert.match(html, /Price units are unverified/u);
  assert.doesNotMatch(html, /Charts are informational/u);
  assert.doesNotMatch(html, /recommend|trending|top movers|personalized/iu);
});

test("Market panel keeps an aggregate scope explanation accessible without a visible label", () => {
  const html = render("market-panel", {
    rows: [{ asset: asset(), priceUsd: 10, scopeLabel: "Aggregated tokenized RWA reference price" }],
    status: "fresh",
    onRefresh: () => {},
    refreshing: false,
    discoverHref: "/discover",
  });
  assert.match(html, /<span class="ds-visually-hidden">Aggregated tokenized RWA reference price<\/span>/u);
  assert.doesNotMatch(html, /home-row__quantity">Aggregated tokenized RWA/u);
});

test("Market panel preserves unavailable, empty and stale states without fabricated rows", () => {
  const error = render("market-panel", {
    rows: [],
    status: "error",
    onRefresh: () => {},
    refreshing: false,
    discoverHref: "/discover",
  });
  assert.match(error, /Market data unavailable/u);
  assert.match(error, /Refresh/u);
  assert.doesNotMatch(error, /home-row/u);

  assert.match(
    render("market-panel", { rows: [], status: "fresh", onRefresh: () => {}, refreshing: false, discoverHref: "/d" }),
    /No assets are available right now/u,
  );

  const stale = render("market-panel", {
    rows: [{ asset: asset(), priceUsd: 10 }],
    status: "stale",
    onRefresh: () => {},
    refreshing: false,
    discoverHref: "/d",
  });
  assert.match(stale, /Showing older market data/u);
  assert.match(stale, /Refresh/u);
  assert.match(stale, /home-row/u);
});

test("Home CSS is a token-only content-aware two-column contract with natural heights", () => {
  const css = readFileSync(new URL("../app/broker/home.css", import.meta.url), "utf8");
  assert.match(css, /\.home \{[\s\S]*container-type: inline-size/u);
  assert.match(css, /@container home \(min-width: 880px\)/u);
  assert.match(css, /grid-template-columns: minmax\(0, 65fr\) minmax\(0, 35fr\)/u);
  assert.match(css, /grid-template-columns: minmax\(0, 1fr\)/u);
  assert.match(css, /gap: var\(--ds-space-3\)/u);
  assert.match(css, /align-items: start/u);
  assert.match(css, /align-content: start/u);
  // New Home styles must consume semantic tokens, never raw colors.
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b/iu);
});

test("Home Mainnet positions identify checked empty, disabled, unavailable and stale evidence", () => {
  const show = view => render("positions-panel", { view, mainnet: true, portfolioHref: "/portfolio", discoverHref: "/discover" });
  assert.match(show({ kind: "loading" }), /Reading your Mainnet portfolio/u);
  assert.match(show({ kind: "unavailable" }), /Mainnet balances could not be verified/u);
  assert.doesNotMatch(show({ kind: "unavailable" }), /Devnet/u);
  assert.match(show({ kind: "disabled" }), /Mainnet balance reads are disabled/u);
  assert.match(show({ kind: "empty" }), /latest wallet snapshot/u);
  assert.match(show({ kind: "stale", rows: [] }), /Showing older holdings/u);
  assert.doesNotMatch(show({ kind: "stale", rows: [] }), /CoinGecko wallet data|No xStock holdings/u);
});
