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
import * as tableData from "../app/broker/table-data.mts";
import * as discoverView from "../app/broker/discover-view.mts";
import * as discoverMetrics from "../app/broker/discover-metrics.mts";
import * as returns from "../lib/market-data/returns.mts";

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

function Button({ children, variant, size, loading = false, disabled, ...rest }) {
  return jsx("button", {
    ...rest,
    type: "button",
    "data-variant": variant,
    "data-size": size,
    disabled: disabled || loading,
    "data-loading": loading ? "true" : undefined,
    children,
  });
}

function CompactControl({ selected = false, className, children, ...rest }) {
  return jsx("button", { ...rest, type: "button", "aria-pressed": selected, className: cx("ds-chip", className), children });
}

function CompactControlGroup({ label, children, className, layout = "compact" }) {
  return jsx("div", { className: cx("ds-chip-group", className), role: "group", "aria-label": label, "data-layout": layout, children });
}

function Icon({ name, className }) {
  return jsx("svg", { className, "aria-hidden": "true", "data-icon": name });
}

function IconButton({ label, icon, disabled, className, onClick, ...rest }) {
  return jsx("button", {
    ...rest,
    type: "button",
    "aria-label": label,
    "data-icon": icon,
    disabled,
    className,
    onClick,
    children: jsx(Icon, { name: icon }),
  });
}

function Input({ id, label, placeholder, value, containerClassName, type = "text" }) {
  return jsx("div", {
    className: cx("ds-field", containerClassName),
    children: [
      jsx("label", { htmlFor: id, className: "ds-field__label", children: label }, "label"),
      jsx("input", { id, type, placeholder, value, "aria-label": label }, "input"),
    ],
  });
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

function AssetLogo({ name }) {
  return jsx("span", { className: "broker-assetLogo", "aria-hidden": "true", children: (name || "").trim().charAt(0).toUpperCase() });
}

const files = {
  "financial-change": "../app/broker/financial-change.tsx",
  SortableColumnHeader: "../components/ui/SortableColumnHeader.tsx",
  FinancialTable: "../components/ui/FinancialTable.tsx",
  Pagination: "../components/ui/Pagination.tsx",
  Disclosure: "../components/ui/Disclosure.tsx",
  "asset-identity": "../app/broker/asset-identity.tsx",
  "discover-columns": "../app/broker/discover-columns.tsx",
  "discover-panel": "../app/broker/discover-panel.tsx",
  sparkline: "../app/broker/sparkline.tsx",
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
      if (id === "./market-presentation.mts" || id === "../market-presentation.mts") return marketPresentation;
      if (id === "./financial-change" || id === "../financial-change") return load("financial-change");
      if (id === "react") return React;
      if (id === "react/jsx-runtime") return { jsx, jsxs, Fragment };
      if (id === "next/link") return { __esModule: true, default: Link };
      if (id === "@/lib/i18n/index.mts") return { __esModule: true, getI18n };
      if (id === "@/components/ui/Button") return { __esModule: true, default: Button };
      if (id === "@/components/ui/CompactControl") return { __esModule: true, default: CompactControl, CompactControlGroup };
      if (id === "@/components/ui/Icon") return { __esModule: true, default: Icon };
      if (id === "@/components/ui/IconButton" || id === "./IconButton") return { __esModule: true, default: IconButton };
      if (id === "@/components/ui/Input") return { __esModule: true, default: Input };
      if (id === "@/components/ui/StateMessage") return { __esModule: true, default: StateMessage };
      if (id === "@/components/ui/Surface") return { __esModule: true, default: Surface };
      if (id === "@/components/ui/FinancialTable" || id === "./FinancialTable") return load("FinancialTable");
      if (id === "@/components/ui/SortableColumnHeader" || id === "./SortableColumnHeader") return load("SortableColumnHeader");
      if (id === "@/components/ui/Pagination" || id === "./Pagination") return load("Pagination");
      if (id === "@/components/ui/Disclosure" || id === "./Disclosure") return load("Disclosure");
      if (id === "./cx") return { cx };
      if (id === "./asset-identity") return load("asset-identity");
      if (id === "./asset-logo") return { __esModule: true, default: AssetLogo };
      if (id === "./discover-columns") return load("discover-columns");
      if (id === "./sparkline") return load("sparkline");
      if (id === "@/lib/market-data/returns.mts") return { __esModule: true, ...returns };
      if (id === "./table-data.mts") return { __esModule: true, ...tableData };
      if (id === "./discover-metrics.mts") return { __esModule: true, ...discoverMetrics };
      if (id === "./discover-view.mts") return { __esModule: true, ...discoverView };
      throw new Error(`Unresolved module in Discover render test: ${id}`);
    },
    console,
  });
  return compiled.exports;
}

function render(name, props) {
  return renderToStaticMarkup(jsx(load(name).default, props));
}

function asset(overrides = {}) {
  return {
    id: "aaplx",
    issuerId: "issuer-aapl",
    ticker: "AAPLx",
    name: "Apple xStock",
    underlying: "AAPL",
    exchange: "NASDAQ",
    type: "stock",
    logo: null,
    priceUsd: 353.085,
    change: null,
    tokenIsin: "",
    underlyingIsin: null,
    description: "",
    mint: "XDmChzKHMWhtW6vSf4NEAFV7wiVptdMJu3BEBQZV5wc",
    decimals: 8,
    tokenProgram: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
    verification: "verified",
    halted: false,
    returns: { change7dPercent: "2.5", change30dPercent: "-4.25", change1yPercent: "0" },
    sparkline7d: [1, 2, 3, 2.5],
    volume24hUsd: "1000",
    marketCapUsd: "2000",
    liquidityUsd: "300",
    ...overrides,
  };
}

const defaultState = { query: "", category: "all", page: 1, metrics: null, sort: { key: "asset", direction: "ascending" } };

function panel(overrides = {}) {
  const assets = overrides.assets ?? [asset(), asset({ id: "spyx", ticker: "SPYx", name: "S&P 500 xStock", type: "etf", exchange: "NYSE ARCA", priceUsd: 512.3 })];
  const rows = overrides.rows ?? assets.map((item) => ({ asset: item }));
  const catalog = overrides.catalog ?? {
    status: overrides.status ?? "fresh",
    assets,
    fetchedAt: 1_000,
    environment: "stage",
    cluster: "devnet",
  };
  const result = overrides.result ?? { rows, total: rows.length, pages: 1, page: 1 };
  return render("discover-panel", {
    catalog,
    status: overrides.status ?? "fresh",
    state: overrides.state ?? defaultState,
    result,
    rows,
    refreshing: overrides.refreshing ?? false,
    onUpdate: () => {},
    onRefresh: () => {},
    onNavigate: () => {},
  });
}

test("Discover renders the compact toolbar, return columns and remaining controls", () => {
  const html = panel();
  // Required environment notice is owned by the shell; the panel adds no banner.
  assert.doesNotMatch(html, /Demo workspace/);
  // Toolbar: filters, filled search and circular refresh.
  assert.match(html, /aria-label="Filter by asset type"/);
  assert.match(html, /aria-pressed="true"[^>]*>All assets</);
  assert.match(html, />Stocks<\/button>/);
  assert.match(html, />ETFs<\/button>/);
  assert.match(html, /placeholder="Search assets"/);
  assert.match(html, /class="ds-field discover-search"/);
  assert.match(html, /aria-label="Refresh market data"/);
  assert.match(html, /<caption class="ds-visually-hidden">Official xStocks assets with indicative USD reference prices\.<\/caption>/);
  assert.match(html, /style="width:14%"/);
  assert.match(html, /style="width:7rem"/);
  assert.match(html, /style="width:9rem"/);
  // The redundant Market/Solana column is gone; returns and the sparkline replace it.
  const headerOrder = ["Asset", "Type", "Price", "7-day change", "30-day change", "7-day price trend"].map((name) => html.indexOf(`>${name}</span>`));
  assert.ok(headerOrder.every((position) => position > -1));
  assert.deepEqual([...headerOrder].sort((a, b) => a - b), headerOrder);
  assert.doesNotMatch(html, />Market<\/span>/);
  assert.match(html, /<button type="button" class="ds-sortable-header"/);
  assert.match(html, /aria-label="Sort by Price, ascending"/);
  assert.match(html, /aria-label="Sort by 7-day change, ascending"/);
  // Only the active column shows an arrow.
  assert.equal((html.match(/ds-sortable-header__arrow/gu) ?? []).length, 1);
  assert.match(html, /aria-sort="ascending"/);
  // A single page shows only the actual count; no navigation controls.
  assert.match(html, /class="ds-pagination__summary" role="status">2 assets</);
  assert.doesNotMatch(html, /aria-label="Previous page"|aria-label="Next page"|ds-pagination__status/);
  assert.match(html, /<summary class="ds-disclosure__summary">Market data information<\/summary>/);
  assert.match(html, /<summary class="ds-disclosure__summary">More market metrics<\/summary>/);
});

test("single-page pagination shows the actual count and hides controls", () => {
  const one = panel({ assets: [asset()] });
  assert.match(one, /class="ds-pagination__summary" role="status">1 asset</);
  assert.doesNotMatch(one, /aria-label="Previous page"|aria-label="Next page"|ds-pagination__controls/);

  const many = panel({ result: { rows: [{ asset: asset() }], total: 12, pages: 1, page: 1 } });
  assert.match(many, /class="ds-pagination__summary" role="status">12 assets</);
  assert.doesNotMatch(many, /ds-pagination__controls|ds-pagination__status/);
});

test("multi-page pagination keeps ranges, controls and disabled states", () => {
  const first = panel({
    result: { rows: [{ asset: asset() }, { asset: asset({ id: "spyx", ticker: "SPYx" }) }], total: 30, pages: 2, page: 1 },
  });
  assert.match(first, /1–2 of 30 assets/);
  assert.match(first, /class="ds-pagination__controls"/);
  assert.match(first, /ds-pagination__status/);
  const firstPrev = first.match(/<button[^>]*aria-label="Previous page"[^>]*>/u)?.[0] ?? "";
  const firstNext = first.match(/<button[^>]*aria-label="Next page"[^>]*>/u)?.[0] ?? "";
  assert.match(firstPrev, /disabled=""/);
  assert.doesNotMatch(firstNext, /disabled/);

  const second = panel({
    result: { rows: [{ asset: asset() }, { asset: asset({ id: "spyx", ticker: "SPYx" }) }], total: 30, pages: 2, page: 2 },
  });
  assert.match(second, /26–27 of 30 assets/);
  const secondPrev = second.match(/<button[^>]*aria-label="Previous page"[^>]*>/u)?.[0] ?? "";
  const secondNext = second.match(/<button[^>]*aria-label="Next page"[^>]*>/u)?.[0] ?? "";
  assert.doesNotMatch(secondPrev, /disabled/);
  assert.match(secondNext, /disabled=""/);
});

test("Pagination hides the control group for single-page results", () => {
  const html = render("Pagination", {
    summary: "12 assets",
    status: "1 / 1",
    previousLabel: "Previous page",
    nextLabel: "Next page",
    canPrevious: false,
    canNext: false,
    onPrevious: () => {},
    onNext: () => {},
    showControls: false,
  });
  assert.match(html, /class="ds-pagination__summary" role="status">12 assets</);
  assert.doesNotMatch(html, /ds-pagination__controls|aria-label="Previous page"|aria-label="Next page"/);
});

test("desktop Type has its own sortable header and cells while mobile keeps compact metadata", () => {
  const html = panel();
  assert.match(html, /href="\/assets\/aaplx\?network=mainnet"/);
  assert.match(html, /href="\/assets\/spyx\?network=mainnet"/);
  assert.match(html, /aria-label="Sort by Type, ascending"[^>]*>.*?Type<.*?<\/th><th[^>]*>.*?Price</u);
  assert.match(html, /<\/a><\/th><td(?: class="")?><span class="discover-muted">Stock<\/span><\/td>/u);
  assert.match(html, /<\/a><\/th><td(?: class="")?><span class="discover-muted">ETF<\/span><\/td>/u);
  const sorted = panel({ state: { ...defaultState, sort: { key: "type", direction: "ascending" } } });
  assert.match(sorted, /<th scope="col" class="" aria-sort="ascending"><button[^>]*aria-label="Sort by Type, descending"/u);
  assert.match(html, /<span class="discover-price">\$353\.09/);
  assert.match(html, /class="ds-financial-table__align-right"><span class="discover-price">/);
  // Mobile projection shares the data and offers every sortable metric.
  assert.match(html, /class="discover-mobile-meta">Stock · NASDAQ<\/span>/);
  assert.match(html, /<span class="discover-mobile-price">\$353\.09/);
  for (const option of ["Asset: A–Z", "Asset: Z–A", "Type: A–Z", "24-hour change: low to high", "7-day change: high to low", "30-day change: low to high", "1-year change: high to low", "Volume: low to high", "Market cap: high to low", "Liquidity: low to high"]) {
    assert.match(html, new RegExp(`>${option}<`));
  }
});

test("missing values render a muted em dash with an accessible description, never zero", () => {
  const missing = asset({ id: "unkx", ticker: "UNKx", name: "Unknown xStock", type: null, exchange: null, priceUsd: null, change: null, returns: null, sparkline7d: null, volume24hUsd: null, marketCapUsd: null, liquidityUsd: null });
  const html = panel({ assets: [missing], rows: [{ asset: missing }] });
  assert.equal((html.match(/aria-hidden="true">—</gu) ?? []).length >= 2, true);
  assert.match(html, /<td(?: class="")?><span class="discover-muted">Unknown</);
  assert.match(html, /ds-visually-hidden">Price unavailable</);
  assert.match(html, /ds-visually-hidden">Return unavailable</);
  assert.match(html, /ds-visually-hidden">7-day price trend unavailable</);
  assert.match(html, /class="discover-mobile-meta">Unknown</);
  assert.doesNotMatch(html, /\$0\.00|>0\.00%</);
});

test("a valid zero return stays a real value while a missing one stays an em dash", () => {
  const zero = asset({ id: "zerox", ticker: "ZEROx", change: 0, returns: { change7dPercent: "0", change30dPercent: null, change1yPercent: "-0.5" } });
  const html = panel({ assets: [zero], rows: [{ asset: zero }], state: { ...defaultState, metrics: "change,change7d,change30d,change1y" } });
  assert.match(html, /data-tone="neutral">0\.00%/);
  assert.match(html, /data-tone="negative">-0\.50%/);
  assert.match(html, /ds-visually-hidden">Return unavailable</);
});

test("mobile rows stay compact: identity, price/change and one sparkline slot", () => {
  const row = asset({ id: "rowx", ticker: "ROWx" });
  const html = panel({ assets: [row], rows: [{ asset: row }], state: { ...defaultState, metrics: "change,change7d,change30d,change1y,volume,cap,liquidity" } });
  const mobile = html.slice(html.indexOf('class="discover-mobile"'));
  assert.doesNotMatch(mobile, /discover-mobile-extra|discover-mobile-metrics|discover-mobile-metric__label/);
  assert.doesNotMatch(mobile, /discover-sparkline|discover-mobile-spark/);
  // The column control is desktop-only; mobile keeps the full sort selector.
  assert.match(html, /id="discover-sort"/);
});

test("each row has its own sparkline slot with a direction label and empty fallback", () => {
  const up = asset({ id: "upx", ticker: "UPx", sparkline7d: [1, 2, 3] });
  const flat = asset({ id: "flatx", ticker: "FLATx", sparkline7d: [2, 2, 2] });
  const none = asset({ id: "nonex", ticker: "NONEx", sparkline7d: null });
  const html = panel({ assets: [up, flat, none], rows: [up, flat, none].map((item) => ({ asset: item })) });
  assert.match(html, /aria-label="7-day price trend, ending higher"/);
  assert.match(html, /aria-label="7-day price trend, unchanged"/);
  assert.match(html, /class="discover-sparkline discover-sparkline--empty"/);
  // One chart slot per projected row (desktop and mobile), never a hover-only chart.
  // The sparkline is a desktop column only: one slot per desktop row.
  assert.equal((html.match(/class="discover-sparkline[^"]*"/gu) ?? []).length, 3);
  assert.match(html, /<path d="M0\.00,30\.00L52\.00,16\.00L104\.00,2\.00"/);
});

test("mobile metadata shows whichever value exists and uses a middle dot for both", () => {
  const typeOnly = asset({ id: "typeonly", ticker: "TONx", name: "Type only", type: "stock", exchange: null, priceUsd: null });
  const marketOnly = asset({ id: "marketonly", ticker: "MONx", name: "Market only", type: null, exchange: "NASDAQ", priceUsd: null });
  const both = asset({ id: "both", ticker: "BOTHx", name: "Both", type: "etf", exchange: "NYSE ARCA", priceUsd: null });
  const assets = [typeOnly, marketOnly, both];
  const html = panel({ assets, rows: assets.map((item) => ({ asset: item })) });
  assert.match(html, /class="discover-mobile-meta">Stock</);
  assert.match(html, /class="discover-mobile-meta">Unknown · NASDAQ</);
  assert.match(html, /class="discover-mobile-meta">ETF · NYSE ARCA</);
});

test("filtered empty, empty catalog and unavailable states are distinct", () => {
  const filtered = panel({
    assets: [asset()],
    rows: [],
    result: { rows: [], total: 0, pages: 1, page: 1 },
  });
  assert.match(filtered, /No assets found/);
  assert.match(filtered, /Try a different search or reset your filters\./);
  assert.match(filtered, /Reset filters/);
  assert.doesNotMatch(filtered, /No assets available|Market data unavailable/);
  assert.doesNotMatch(filtered, /of 0 assets/);

  const empty = panel({ assets: [], rows: [], result: { rows: [], total: 0, pages: 1, page: 1 } });
  assert.match(empty, /No assets available/);
  assert.doesNotMatch(empty, /No assets found|Market data unavailable/);
  assert.doesNotMatch(empty, /of 0 assets/);

  const unavailable = panel({
    status: "error",
    assets: [],
    rows: [],
    result: { rows: [], total: 0, pages: 1, page: 1 },
    catalog: { status: "error", assets: [], fetchedAt: null, environment: "stage", cluster: "devnet" },
  });
  assert.match(unavailable, /Market data unavailable/);
  assert.match(unavailable, /Asset data could not be loaded\./);
  assert.match(unavailable, />Retry</);
  assert.doesNotMatch(unavailable, /No assets found|No assets available|of 0 assets/);
});

test("stale catalog shows a compact visible warning and keeps the rows", () => {
  const stale = panel({ status: "stale" });
  assert.match(stale, /Showing older market data\./);
  assert.match(stale, /href="\/assets\/aaplx\?network=mainnet"/);
  assert.match(stale, /role="status"/);
});

test("aggregate price scope stays accessible without a visible RWA label", () => {
  const aggregate = asset({ priceScope: "aggregated_rwa" });
  const html = panel({ assets: [aggregate], rows: [{ asset: aggregate }] });
  assert.doesNotMatch(html, />RWA aggregate</);
  assert.match(html, /ds-visually-hidden">Aggregated tokenized RWA reference price, not an individual xStock market price\./);
  // The note is announced once per projection (desktop cell and mobile row).
  assert.equal((html.match(/Aggregated tokenized RWA reference price/gu) ?? []).length, 2);
});

test("refresh exposes loading and disabled state without changing the mechanism", () => {
  const busy = panel({ refreshing: true });
  assert.match(busy, /aria-label="Refresh market data"[^>]*disabled=""/);
  assert.match(busy, /aria-busy="true"/);
});

test("market-data disclosure is collapsed, native and explains the source", () => {
  const html = panel();
  assert.match(html, /<details class="ds-disclosure discover-disclosure">/);
  assert.match(html, /<summary class="ds-disclosure__summary">Market data information<\/summary>/);
  assert.doesNotMatch(html, /Solana Mainnet research|Indicative market prices/);
  assert.match(html, /Indicative reference prices/);
  assert.match(html, /aggregated tokenized RWA references/);
  assert.match(html, /Price units are unverified/);
  assert.match(html, /Market data by CoinGecko/);
});

test("shared FinancialTable stays domain-free and Discover CSS is token-only and content-aware", () => {
  const shared = ["FinancialTable", "SortableColumnHeader", "Pagination", "Disclosure"]
    .map((name) => readFileSync(new URL(`../components/ui/${name}.tsx`, import.meta.url), "utf8"))
    .join("\n");
  for (const forbidden of [
    /from\s+["'][^"']*xstocks/iu,
    /from\s+["'][^"']*portfolio/iu,
    /from\s+["'][^"']*privy/iu,
    /from\s+["'][^"']*@solana\/kit/iu,
    /from\s+["'][^"']*jupiter/iu,
  ]) {
    assert.doesNotMatch(shared, forbidden);
  }
  const css = readFileSync(new URL("../app/broker/discover.css", import.meta.url), "utf8");
  assert.match(css, /\.discover-panel \{[\s\S]*container-type: inline-size/u);
  assert.match(css, /container-name: discover/u);
  assert.match(css, /@container discover \(max-width: 799px\)/u);
  assert.match(css, /\.discover-desktop \{\s*display: none;/u);
  assert.match(css, /\.discover-mobile \{\s*display: block;/u);
  assert.match(css, /\.discover-search \{[\s\S]*width: 260px/u);
  assert.match(css, /\.discover-refresh \{[\s\S]*width: 40px;[\s\S]*height: 40px/u);
  const select = css.match(/\.discover-sort__select \{[^}]*\}/u)?.[0] ?? "";
  assert.match(select, /height: 36px/u);
  assert.match(select, /min-height: 36px/u);
  assert.match(select, /border-bottom: 1px solid var\(--ds-color-border-strong\)/u);
  assert.match(select, /border-radius: var\(--ds-radius-pill\)/u);
  assert.match(select, /background: var\(--ds-color-surface-secondary\)/u);
  assert.match(select, /font-size: var\(--ds-font-size-auxiliary\)/u);
  assert.match(select, /font-weight: 500/u);
  assert.doesNotMatch(select, /border: 1px solid/u);
  // Responsive rows: the chart slot has a bounded, responsive size and the
  // extra metrics wrap instead of forcing document horizontal overflow at the
  // 320/390 mobile widths; the desktop table returns above the 799px container.
  assert.match(css, /\.discover-sparkline \{[\s\S]*?width: 104px;[\s\S]*?max-width: 100%;[\s\S]*?height: 32px/u);
  assert.match(css, /\.discover-mobile-row \{[\s\S]*?min-width: 0;/u);
  assert.doesNotMatch(css, /\.discover-mobile-spark/u);
  assert.match(css, /\.discover-metrics__options \{[\s\S]*?flex-wrap: wrap;/u);
  assert.match(css, /@container discover \(max-width: 799px\)[\s\S]*?\.discover-metrics \{\s*display: none;/u);
  // New Discover styles must consume semantic tokens, never raw colors.
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b/iu);
  const ui = readFileSync(new URL("../components/ui/ui.css", import.meta.url), "utf8");
  assert.match(ui, /\.ds-financial-table \{/u);
  assert.match(ui, /\.ds-sortable-header \{/u);
  assert.match(ui, /\.ds-pagination \{/u);
  assert.match(ui, /\.ds-disclosure__summary \{/u);
});
