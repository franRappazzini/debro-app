import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import { jsx, jsxs, Fragment } from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import { getI18n } from "../lib/i18n/index.mts";
import { compatibleMarketAsset, compatibleMarketValuation, estimatedTotal, estimatedValue, exactQuantity, lastKnownValuation, portfolioState, positionMarketChange } from "../lib/portfolio/view.mts";
import * as jupiterPortfolioDisplay from "../lib/portfolio/jupiter-portfolio-display.mts";
import * as explorer from "../lib/portfolio/explorer.mts";
import { portfolioOptions } from "../lib/data/portfolio.mts";
import { sortFinancialRows } from "../app/broker/table-data.mts";
import { investedView, positionsView } from "../app/broker/home/home-view.mts";

function render(query, quotes = new Map(), screen = "portfolio-table", { now = 0, mainnet = false, marketAssets = [], wallet = null, developmentWalletState } = {}) {
  const tables = [], refreshes = [];
  function load(component) {
    const path = component === "home/home-view" ? "../app/broker/home/home-view.mts" : `../app/broker/${component}.tsx`;
    const source = ts.transpileModule(readFileSync(new URL(path, import.meta.url), "utf8"), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS } }).outputText;
    const compiled = { exports: {} };
    vm.runInNewContext(source, {
      exports: compiled.exports, module: compiled,
      process: { env: { NEXT_PUBLIC_DEBRO_CANARY: String(mainnet) } },
      require: name => {
        if (name === "react") return { useState: value => [value === 0 ? now : value, () => {}], useEffect: () => {} };
        if (name === "react/jsx-runtime") return { jsx, jsxs, Fragment };
        if (name === "@tanstack/react-query") return { useQueryClient: () => ({ invalidateQueries: () => {} }), useQueries: ({ queries }) => queries.map(() => ({})), useQuery: options => { assert.equal(options.queryKey, portfolioOptions.queryKey); return { refetch: () => refreshes.push(true), ...query }; } };
        if (name === "@/app/auth/chain") return { useDevelopmentMainnetReads: () => developmentWalletState !== undefined };
        if (name.includes("i18n")) return { getI18n };
        if (name === "@/lib/market-data/contract.mts") return { marketValuationRetentionMs: 86_400_000 };
        if (name === "./market-freshness.mts") return { marketAtElapsed: data => data };
        if (name.includes("data/queries")) return { privateJson: () => { throw Error("not mounted"); }, refreshMarketData: async () => undefined };
        if (name.includes("data/portfolio")) return { selectedPortfolioOptions: () => portfolioOptions };
        if (name.includes("portfolio/view") || name.includes("portfolio/view.mts")) return { compatibleMarketAsset, compatibleMarketValuation, estimatedTotal, estimatedValue, exactQuantity, lastKnownValuation, portfolioState, positionMarketChange };
        if (name === "./activity-tabs") return { default: ({ primary }) => primary };
        if (name === "./investment-history") return { default: () => null };
        if (name === "./portfolio-query" || name === "../app/broker/portfolio-query") return load("portfolio-query");
        if (name === "./home/home-view" || name === "../app/broker/home/home-view" || name.includes("home-view")) return { investedView, positionsView };
        if (name === "./portfolio/invested-assets-panel") return load("portfolio/invested-assets-panel");
        if (name === "./home/invested-assets-panel") return load("home/invested-assets-panel");
        if (name === "../data-status" || name === "./data-status") return load("data-status");
        if (name === "./allocation-bar") return { default: () => jsx("div", { children: "Allocation" }) };
        if (name === "../wallet-session" || name === "./wallet-session") return { WalletFunds: () => null, useWalletSession: () => developmentWalletState ? { state: developmentWalletState, selected: null } : wallet ? { selected: { address: wallet } } : null };
        if (name === "@/lib/portfolio/explorer.mts") return explorer;
        if (name === "@/lib/portfolio/jupiter-portfolio-display.mts") return jupiterPortfolioDisplay;
        if (name === "./token-account-links") return { default: ({ accounts, cluster }) => (accounts ?? []).length ? jsxs(Fragment, { children: accounts.map(account => jsx("a", { href: `https://explorer.solana.com/account/${account.address}${cluster === "devnet" ? "?cluster=devnet" : ""}`, children: "↗" }, account.address)) }) : null };
        if (name === "@/components/ui/FinancialText") return { default: ({ children, className }) => jsx("span", { className, children }) };
        if (name === "./market-query") return { useMarketData: () => ({ viewState: "loading", data: { assets: marketAssets } }) };
        if (name === "./market-presentation.mts") return {};
        if (name === "./home/home-layout") return { default: ({ invested, positions, market }) => jsxs("main", { children: [invested, positions, market] }) };
        if (name === "./home/market-panel") return { MarketPanelLoading: () => null };
        if (name === "./home/positions-panel") return { default: ({ view }) => jsx("div", { children: view.rows?.map(row => row.asset.ticker).join(",") }) };
        if (name === "./portfolio/allocation-panel") return { default: () => jsx("div", { children: "Allocation" }) };
        if (name === "./portfolio-columns") return load("portfolio-columns");
        if (name === "./market-change") return { default: () => null };
        if (name === "next/link") return { default: props => jsx("a", props) };
        if (name === "./asset-identity") return { default: ({ asset }) => jsx("span", { children: asset.ticker }) };
        if (name === "./table-data.mts") return { sortFinancialRows, toggleSort: (s, k) => ({ key: k, direction: s.key === k && s.direction === "ascending" ? "descending" : "ascending" }) };
        if (name === "./reference-prices") return { useReferencePrices: () => quotes };
        if (name === "@/components/ui/FinancialTable") return { default: props => { tables.push(props); return jsx("table", { children: (props.rows || []).map(row => jsx("tr", { children: jsx("td", { children: row.quantity }) }, row.asset.id)) }); } };
        if (name === "@/components/ui/Surface") return { default: ({ children, ...rest }) => jsx("div", { ...rest, children }) };
        if (name === "@/components/ui/Button") return { default: ({ children, ...rest }) => jsx("button", { ...rest, children }) };
        if (name === "@/components/ui/IconButton") return { default: props => jsx("button", { "aria-label": props.label, children: null }) };
        if (name === "@/components/ui/StateMessage") return { default: ({ title, description }) => jsxs("div", { children: [jsx("p", { children: title }), description ? jsx("p", { children: description }) : null] }) };
        if (name === "@/components/ui/Skeleton") return { default: ({ label }) => jsx("span", { "aria-label": label }) };
        if (name === "@/components/ui/Disclosure") return { default: ({ children, label, className }) => jsxs("details", { className, children: [jsx("summary", { children: label }), children] }) };
        if (name === "./icons") return { default: () => null };
        throw Error(name);
      },
    });
    return compiled.exports;
  }
  return { html: renderToStaticMarkup(jsx(load(screen).default, {})), tables };
}

const empty = { walletCount: 1, positions: [], fetchedAt: Date.now(), cluster: "devnet", status: "fresh" };
test("real Portfolio renders empty and no-wallet states without illustrative rows or totals", () => {
  const result = render({ data: empty });
  assert.match(result.html, /No investments yet/u); assert.doesNotMatch(result.html, /<table|AAPL|NVDA|TSLA|Holding details/u);
  assert.match(render({ data: { ...empty, walletCount: 0 } }).html, /Wallet unavailable/u);
  assert.match(render({}).html, /Portfolio/u);
  assert.match(render({ isError: true }).html, /Holdings unavailable/u);
});
test("Portfolio retains authorized content during refresh and shows stale/valuation behavior", () => {
  const asset = { id: "fixture", issuerId: "fixture", ticker: "FIX", name: "Fixture", underlying: "FIX", exchange: null, type: "stock", priceUsd: null, change: null };
  const position = { asset, rawAmount: "123456789", baseAmount: "1.23456789", uiAmount: "1.23456789", scaled: false };
  const data = { ...empty, fetchedAt: 1_000, positions: [position] }, prices = new Map([[asset.id, 10]]);
  const fresh = render({ data, isFetching: true }, prices).html;
  assert.match(fresh, /\$12\.35/u); assert.match(fresh, /1\.23456789/u);
  assert.doesNotMatch(fresh, /Reading your Devnet portfolio|skeleton|Demo/u);
  for (const failed of [false, true]) {
    const stale = render({ data, isError: failed }, prices, "portfolio-table", { now: failed ? 1_000 : 301_001 }).html;
    assert.match(stale, /Showing older holdings/u); assert.match(stale, /1\.23456789/u); assert.match(stale, /Value unavailable/u);
    assert.doesNotMatch(stale, /\$12\.35/u);
  }
  const scaled = render({ data: { ...data, positions: [{ ...position, scaled: true, uiAmount: "2.46913578" }] } }, prices).html;
  assert.match(scaled, /2\.46913578/u); assert.match(scaled, /Value unavailable/u); assert.doesNotMatch(scaled, /\$12\.35|\$24\.69/u);
});
test("Portfolio values every position and withholds an incomplete subtotal", () => {
  const positions = Array.from({ length: 6 }, (_, i) => ({ asset: { id: `fixture${i}`, ticker: `FIX${i}`, name: "Fixture", underlying: "FIX", exchange: null, type: "stock", priceUsd: null, change: null }, rawAmount: "100000000", baseAmount: "1", uiAmount: "1", scaled: false }));
  const data = { ...empty, positions }, prices = new Map(positions.map(position => [position.asset.id, 10]));
  assert.match(render({ data }, prices).html, /\$60\.00/u);
  prices.delete("fixture5");
  const incomplete = render({ data }, prices).html;
  assert.match(incomplete, /Value unavailable/u); assert.doesNotMatch(incomplete, /\$50\.00|\$60\.00/u);
});
test("background refresh keeps the real empty state; failed refresh labels retained data stale", () => {
  const loading = render({ data: empty, isFetching: true }).html;
  assert.match(loading, /No investments yet/u); assert.doesNotMatch(loading, /Reading your Devnet portfolio|skeleton/u);
  const stale = render({ data: empty, isError: true }).html;
  assert.match(stale, /Showing older holdings/u);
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

test("Mainnet Portfolio distinguishes disabled, unavailable, stale and verified zero", () => {
  const mainnet = { ...empty, cluster: "mainnet", fetchedAt: 1_000, indexedAt: 1_000, positionsStatus: "fresh", fundsStatus: "fresh" };
  const show = (query, now = 1_000) => render(query, new Map(), "portfolio-table", { now, mainnet: true }).html;
  assert.match(show({}), /Reading your Mainnet portfolio/u);
  assert.match(show({ isError: true }), /Mainnet balances could not be verified/u);
  assert.match(show({ data: { ...mainnet, positionsStatus: "unavailable" }, isError: true }), /Mainnet balances could not be verified/u);
  const disabled = show({ data: { ...mainnet, fundsStatus: "disabled", positionsStatus: "unavailable", walletCount: 0 } });
  assert.match(disabled, /Mainnet balance reads are disabled/u);
  assert.doesNotMatch(disabled, /Wallet unavailable|No investments yet|\$0\.00/u);
  const stale = show({ data: mainnet }, 301_001);
  assert.match(stale, /Showing older holdings/u);
  assert.doesNotMatch(stale, /Mainnet checked|\$0\.00/u);
  assert.match(show({ data: mainnet }), /latest wallet snapshot/u);
  assert.match(show({ data: mainnet }), /\$0\.00/u);
});
test("Mainnet shared portfolio query presents CoinGecko xStock valuation and retains stale values", () => {
  const position = { asset: { id: "aaplx", ticker: "AAPLx", name: "Apple", underlying: "AAPL", exchange: null, type: "stock", priceUsd: null, change: null }, rawAmount: "286420", baseAmount: "0.0028642", uiAmount: "0.0057284", scaled: true, indicativePriceUsd: 150, indicativeValueUsd: 0.85926, quantityValidUntil: 30_000, multiplierChangeAt: 255_000 };
  const data = { ...empty, cluster: "mainnet", fetchedAt: 1000, indexedAt: 1000, positionsStatus: "fresh", fundsStatus: "fresh", positions: [position] };
  const fresh = render({ data }, new Map(), "portfolio-table", { now: 2000, mainnet: true });
  assert.equal(fresh.tables[0].rows[0].value, 0.85926);
  assert.equal(fresh.tables[0].rows[0].asset.priceUsd, 150);
  assert.match(fresh.html, /\$0\.86/u);
  const stale = render({ data, isError: true }, new Map(), "portfolio-table", { now: 2000, mainnet: true });
  assert.match(stale.html, /Showing older holdings/u);
  assert.equal(stale.tables[0].rows[0].value, 0.85926);
  const expired = render({ data }, new Map(), "portfolio-table", { now: 30_001, mainnet: true });
  assert.doesNotMatch(expired.html, /Showing older holdings/u);
  assert.equal(expired.tables[0].rows[0].value, 0.85926);
  const lastCached = render({ data }, new Map(), "portfolio-table", { now: 254_999, mainnet: true });
  assert.doesNotMatch(lastCached.html, /Showing older holdings/u);
  assert.equal(lastCached.tables[0].rows[0].value, 0.85926);
  const activation = render({ data }, new Map(), "portfolio-table", { now: 255_000, mainnet: true });
  assert.match(activation.html, /Showing older holdings/u);
  assert.equal(activation.tables[0].rows[0].value, null);
  const staleProvider = render({ data: { ...data, fetchedAt: 181_000 } }, new Map(), "portfolio-table", { now: 181_000, mainnet: true });
  assert.match(staleProvider.html, /Showing older holdings/u);
});
test("Mainnet valuation follows current RPC quantity with a compatible independent market quote", () => {
  const position = { asset: { id: "aaplx", mint: "mint", verification: "verified", ticker: "AAPLx", name: "Apple", type: "stock" },
    rawAmount: "200", baseAmount: "2", uiAmount: "2", multiplier: 1, scaled: true };
  const data = { ...empty, cluster: "mainnet", fetchedAt: 1000, positionsStatus: "fresh", fundsStatus: "fresh", positions: [position] };
  const market = { assetId: "aaplx", mint: "mint", network: "solana-mainnet", priceScope: "individual_xstock", priceFreshness: "fresh", indicativePriceUsd: "10" };
  const value = render({ data }, new Map(), "portfolio-table", { now: 2000, mainnet: true, marketAssets: [market] });
  assert.equal(value.tables[0].rows[0].value, 20);
  const changed = render({ data: { ...data, positions: [{ ...position, rawAmount: "300", baseAmount: "3", uiAmount: "3" }] } },
    new Map(), "portfolio-table", { now: 2000, mainnet: true, marketAssets: [market] });
  assert.equal(changed.tables[0].rows[0].value, 30);
  const unverified = render({ data: { ...data, positions: [{ ...position, multiplier: 2, uiAmount: "4" }] } },
    new Map(), "portfolio-table", { now: 2000, mainnet: true, marketAssets: [market] });
  assert.equal(unverified.tables[0].rows[0].value, null);
  const scaled = { ...position, decimals: 8, rawAmount: "200000000", baseAmount: "2", uiAmount: "4", multiplier: 2 };
  const evidence = { ...market, statisticsFreshness: "fresh", onchainValuation: {
    rawSupply: "1000000000.0", normalizedSupply: "10", priceUsd: "10", fdvUsd: "100" } };
  const scaledView = render({ data: { ...data, positions: [scaled] } }, new Map(), "portfolio-table", { now: 2000, mainnet: true, marketAssets: [evidence] });
  assert.equal(scaledView.tables[0].rows[0].value, 20);
  assert.equal(scaledView.tables[0].rows[0].asset.priceUsd, 5);
});
test("a missing provider observation and unavailable initial read never render an empty-wallet zero", () => {
  const missing = { ...empty, cluster: "mainnet", fetchedAt: 1000, indexedAt: null, positionsStatus: "unavailable", fundsStatus: "unavailable", positions: [] };
  const output = render({ data: missing }, new Map(), "portfolio-table", { now: 1000, mainnet: true }).html;
  assert.match(output, /Holdings unavailable/u);
  assert.doesNotMatch(output, /\$0\.00|No investments yet|No supported xStocks/u);
});

test("normally cached Home and Portfolio show the observation time, holdings, valuation and allocation without warnings", () => {
  const fetchedAt = Date.UTC(2026, 11, 4, 18, 0);
  const indexedAt = fetchedAt - 70_000;
  const position = {
    asset: { id: "aaplx", ticker: "AAPLx", name: "Apple", type: "stock" },
    rawAmount: "1", baseAmount: "1", uiAmount: "1", scaled: false, indicativePriceUsd: 23, indicativeValueUsd: 23,
  };
  const data = { ...empty, cluster: "mainnet", fetchedAt, indexedAt, fundsStatus: "fresh", positionsStatus: "fresh", positions: [position] };
  const { date } = getI18n();
  const format = timestamp => date(new Date(timestamp), { dateStyle: "short", timeStyle: "short" });
  for (const screen of ["home-overview", "portfolio-table"]) {
    const options = { now: fetchedAt + 299_999, mainnet: true };
    const cached = render({ data }, new Map(), screen, options).html;
    assert.ok(cached.includes("Updated: <time"));
    assert.ok(cached.includes(format(fetchedAt) + " UTC"));
    assert.ok(!cached.includes(format(indexedAt) + " UTC"));
    assert.match(cached, /\$23\.00/u);
    assert.match(cached, /aaplx/iu);
    assert.match(cached, /Allocation/u);
    assert.doesNotMatch(cached, /P&amp;L|profit and loss|Avg buy|average purchase|cost basis/iu);
    assert.doesNotMatch(cached, /Showing older holdings|out of date/u);
    const stale = render({ data: { ...data, positionsStatus: "stale", fundsStatus: "stale" } }, new Map(), screen, options).html;
    assert.doesNotMatch(stale, /Allocation/u);
    assert.match(stale, /out of date/u);
  }
});

test("Mainnet holdings reuse the shared market logo and 24h change by exact identity", () => {
  const position = { asset: { id: "aaplx", mint: "mint", verification: "verified", ticker: "AAPLx", name: "Apple", type: "stock", priceUsd: null, change: null },
    rawAmount: "200", baseAmount: "2", uiAmount: "2", multiplier: 1, scaled: false, indicativePriceUsd: 150, indicativeValueUsd: 300 };
  const data = { ...empty, cluster: "mainnet", fetchedAt: 1000, indexedAt: 1000, positionsStatus: "fresh", fundsStatus: "fresh", positions: [position] };
  const market = { assetId: "aaplx", mint: "mint", network: "solana-mainnet", imageUrl: "https://coin-images.coingecko.com/aaplx.png",
    indicativePriceUsd: "10", change24hPercent: "1.5", priceScope: "individual_xstock", priceFreshness: "fresh" };
  const row = render({ data }, new Map(), "portfolio-table", { now: 2000, mainnet: true, marketAssets: [market] }).tables[0].rows[0];
  assert.equal(row.asset.logo, market.imageUrl);
  assert.equal(row.asset.priceUsd, 10);
  assert.equal(row.change.value, "1.5");
  assert.equal(row.change.reference, false);
  const mismatched = render({ data }, new Map(), "portfolio-table", { now: 2000, mainnet: true, marketAssets: [{ ...market, mint: "other" }] }).tables[0].rows[0];
  assert.equal(mismatched.asset.logo, null);
  assert.equal(mismatched.change, null);
  assert.equal(mismatched.asset.priceUsd, 150);
});

const explorerWallet = "11111111111111111111111111111111";
const explorerOtherWallet = "So11111111111111111111111111111111111111112";
const explorerMint = "XDmChzKHMWhtW6vSf4NEAFV7wiVptdMJu3BEBQZV5wc";
const explorerAta = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
const explorerNonAta = "6QN8b6mHuwL2rL1Sr4uk1akzmmb99xLqJbLd9xHozP1c";
function explorerPortfolio() {
  const asset = { id: "fixture", ticker: "FIX", name: "Fixture", type: "stock" };
  const position = { asset: { ...asset, mint: explorerMint }, rawAmount: "10", baseAmount: "10", uiAmount: "10", scaled: false };
  return { ...empty, associatedWallets: [explorerWallet], positions: [position],
    tokenAccounts: [
      { address: explorerNonAta, owner: explorerWallet, mint: explorerMint, program: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", decimals: 8, atoms: "4", state: "initialized" },
      { address: explorerAta, owner: explorerWallet, mint: explorerMint, program: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", decimals: 8, atoms: "6", state: "initialized", isAta: true },
    ] };
}
test("Portfolio mobile rows show exact quantity and value with secondary tools in a collapsed disclosure", () => {
  const data = explorerPortfolio();
  Object.assign(data.positions[0], { rawAmount: "10", baseAmount: "0.0000001", uiAmount: "0.0000001" });
  const html = render({ data }, new Map([["fixture", 10]])).html;
  const row = html.match(/<a class="portfolio-mobile-row" href="\/assets\/fixture">([\s\S]*?)<\/a>/u)?.[1];
  assert.ok(row);
  assert.match(row, /0\.0000001 units/u);
  assert.match(row, /Market Value.*\$0\.00/u);
  assert.doesNotMatch(row, /Price|Avg buy|Why\?|<details|<a[ >]/u);

  const details = html.match(/<details class="portfolio-mobile-details">.*?<\/details>/u)?.[0];
  assert.ok(details);
  assert.match(details, /<summary>Holding details<\/summary>/u);
  assert.match(details, /Price.*\$10\.00.*Explorer/u);
  assert.ok(details.includes(`explorer.solana.com/account/${explorerAta}`));
  assert.ok(details.includes(`explorer.solana.com/account/${explorerNonAta}`));
});

test("Portfolio mobile rows distinguish an unavailable value from a displayed zero", () => {
  const html = render({ data: explorerPortfolio() }).html;
  const row = html.match(/<a class="portfolio-mobile-row"[^>]*>([\s\S]*?)<\/a>/u)?.[1];
  assert.ok(row);
  assert.match(row, /—.*Value unavailable/u);
  assert.doesNotMatch(row, /\$0\.00/u);
});

test("Mainnet explorer links stay inside the selected wallet", () => {
  const data = { ...explorerPortfolio(), cluster: "mainnet", positionsStatus: "fresh", fundsStatus: "fresh", associatedWallets: [explorerWallet, explorerOtherWallet],
    tokenAccounts: [...explorerPortfolio().tokenAccounts,
      { address: "7YttLkHDoNj9wyDur5Lr6Xm1nCmnxMzcZFn2rM5bY3kr", owner: explorerOtherWallet, mint: explorerMint, program: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", decimals: 8, atoms: "99", state: "initialized" }] };
  const html = render({ data }, new Map(), "portfolio-table", { mainnet: true, wallet: explorerWallet }).html;
  assert.match(html, new RegExp(`explorer\\.solana\\.com/account/${explorerAta}`, "u"));
  assert.doesNotMatch(html, /explorer\.solana\.com\/account\/7YttLkHDoNj9wyDur5Lr6Xm1nCmnxMzcZFn2rM5bY3kr/u);
});
test("Devnet explorer links carry the cluster parameter", () => {
  const html = render({ data: explorerPortfolio() }, new Map()).html;
  assert.match(html, /explorer\.solana\.com\/account\/[^"]+\?cluster=devnet/u);
});

test("candidate Portfolio identifies Jupiter and withholds expired and incomplete indicative totals", () => {
  const positions = ["Apple", "Tesla"].map((name, index) => ({
    asset: { id: name.toLowerCase(), mint: `fixture-mint-${index}`, ticker: name, name, type: "stock", logo: null, priceUsd: null, change: null },
    rawAmount: "100000000", baseAmount: "1", uiAmount: "1.5", multiplier: 1.5, scaled: true,
  }));
  const valuation = atoms => ({ atoms, multiplier: 1.5, priceUsd: null, valueUsd: "1.23", validUntil: 2_000 });
  const jupiterValuations = Object.fromEntries(positions.map(position => [position.asset.mint, valuation(position.rawAmount)]));
  const data = { ...empty, cluster: "mainnet", fundsStatus: "fresh", positionsStatus: "fresh",
    fetchedAt: 1_000, positions, jupiterValuations };
  const candidate = render({ data }, new Map(), "portfolio-table", { now: 1_000, mainnet: true }).html;
  assert.match(candidate, /Estimated USD values use compatible Jupiter prices/u);
  assert.doesNotMatch(candidate, /CoinGecko prices/u);
  assert.match(candidate, /\$2\.46/u);
  assert.match(candidate, /Allocation/u);
  const expired = render({ data }, new Map(), "portfolio-table", { now: 2_000, mainnet: true }).html;
  assert.doesNotMatch(expired, /\$2\.46|Allocation/u);
  const partial = render({ data: { ...data, jupiterValuations: { [positions[0].asset.mint]: valuation(positions[0].rawAmount) } } },
    new Map(), "portfolio-table", { now: 1_000, mainnet: true }).html;
  assert.match(partial, /\$1\.23/u);
  assert.doesNotMatch(partial, /\$2\.46|Allocation/u);
});


test("Development Mainnet holdings prompt for wallet selection without reporting a provider failure", () => {
  const { html } = render({ isError: false }, new Map(), "portfolio-table", { developmentWalletState: "select" });
  assert.match(html, /Select a wallet in your account menu/u);
  assert.doesNotMatch(html, /Holdings unavailable|Positions unavailable/iu);
});
