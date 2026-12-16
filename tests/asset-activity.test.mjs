import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import { jsx, jsxs, Fragment } from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import { getI18n } from "../lib/i18n/index.mts";
import { exactQuantity } from "../lib/portfolio/view.mts";

function renderPositions(mint, rows = [], state = "holdings", mainnet = false) {
  const source = ts.transpileModule(readFileSync(new URL("../app/broker/asset-activity.tsx", import.meta.url), "utf8"), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS } }).outputText;
  const compiled = { exports: {} };
  const wrapper = ({ children }) => jsx("div", { children });
  vm.runInNewContext(source, { module: compiled, exports: compiled.exports, require: name => {
    if (name === "react") return { useState: () => ["positions", () => {}] };
    if (name === "react/jsx-runtime") return { jsx, jsxs, Fragment };
    if (name === "next/link") return { default: wrapper };
    if (name === "@/lib/i18n/index.mts") return { getI18n };
    if (name === "@/lib/portfolio/view.mts") return { exactQuantity };
    if (name === "./portfolio-query") return { usePortfolio: () => ({ query: { data: { walletCount: 1 }, refetch() {} }, state, mainnet, rows }) };
    if (name === "./investment-history") return { default: ({ assetId }) => mainnet ? jsx("div", { "data-history-asset": assetId }) : null };
    if (name === "./activity-tabs") return { default: ({ primaryLabel, primary, history }) => jsxs("div", { children: [jsx("span", { children: primaryLabel }), primary, history] }) };
    if (name === "./asset-identity") return { default: () => null };
    if (name === "@/components/ui") return { Surface: wrapper, Skeleton: ({ label }) => jsx("span", { "aria-label": label }), FinancialTable: ({ label, rows }) => jsx("div", { "data-label": label, children: rows.map(row => jsx("span", { key: row.asset.id, children: row.asset.id })) }), Button: wrapper, StateMessage: ({ title, description }) => jsx("p", { children: [title, description] }) };
    if (name === "./token-account-links") return { default: ({ accounts, cluster }) => (accounts ?? []).length
      ? jsx("a", { href: `https://explorer.solana.com/account/${accounts[0].address}${cluster === "devnet" ? "?cluster=devnet" : ""}`, children: "explorer" }) : null };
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

test("asset detail shows only the selected verified asset and no order-book or balance tabs", () => {
  const rows = [
    { asset: { id: "asset", mint: "verified-mint", name: "Selected", ticker: "SEL" }, quantity: "1", value: 1 },
    { asset: { id: "other", mint: "other-mint", name: "Unrelated", ticker: "OTH" }, quantity: "2", value: 2 },
  ];
  const html = renderPositions("verified-mint", rows);
  assert.match(html, />Positions</);
  assert.match(html, /data-label="Positions"/);
  assert.match(html, />asset</);
  assert.doesNotMatch(html, />other</);
  for (const label of ["Balances", "Open orders", "Order history", "Trade history"]) assert.doesNotMatch(html, new RegExp(label));
  assert.doesNotMatch(html, /role="tablist"/);
});

test("missing wallet does not imply an empty position", () => {
  const html = renderPositions("verified-mint", [], "noWallet");
  assert.match(html, /Wallet unavailable\./);
  assert.doesNotMatch(html, /You do not hold this asset/);
});

test("tab text meets contrast while selected fill limitation remains explicit", () => {
  const luminance = hex => { const channels = hex.slice(1).match(/../g).map(v => parseInt(v, 16) / 255).map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4); return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2]; };
  const contrast = (a, b) => { const x = luminance(a), y = luminance(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  assert.ok(contrast("#202124", "#E6E7EB") >= 4.5);
  assert.ok(contrast("#F5F5F6", "#303239") >= 4.5);
  assert.ok(contrast("#E6E7EB", "#FAFAFA") < 3);
  assert.ok(contrast("#303239", "#202228") < 3);
  const styles = readFileSync(new URL("../components/ui/ui.css", import.meta.url), "utf8");
  const tabStyles = [...styles.matchAll(/\.ds-tabs[^{}]*\{[^}]*\}/g)].map(match => match[0]).join("\n");
  assert.doesNotMatch(tabStyles, /text-decoration[^;]*:\s*underline|text-decoration-thickness|text-underline-offset/);
  assert.match(tabStyles, /:focus-visible/);
});

test("Mainnet asset detail distinguishes no position from missing or stale evidence", () => {
  const render = state => renderPositions("verified-mint", [], state, true);
  assert.match(render("loading"), /Reading your Mainnet portfolio/u);
  assert.match(render("disabled"), /Mainnet balance reads are disabled/u);
  assert.match(render("unavailable"), /Mainnet balances could not be verified/u);
  assert.match(render("stale"), /Showing older holdings/u);
  assert.doesNotMatch(render("stale"), /Mainnet checked/u);
  assert.match(render("empty"), /No position in the latest CoinGecko wallet data/u);
  assert.match(render("empty"), /data-history-asset="asset"/u);
  assert.doesNotMatch(renderPositions(null, [], "empty", true), /data-history-asset/u);
});

test("Positions link each verified token account for the selected asset and network", () => {
  const rows = [{ asset: { id: "asset", mint: "verified-mint", name: "Selected", ticker: "SEL" }, quantity: "1", value: 1, network: "mainnet",
    tokenAccounts: [{ address: "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM", program: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb", state: "initialized", isAta: true }] }];
  const html = renderPositions("verified-mint", rows);
  assert.match(html, /https:\/\/explorer\.solana\.com\/account\/9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM/u);
  assert.doesNotMatch(renderPositions("verified-mint", [{ ...rows[0], tokenAccounts: [] }]), /explorer\.solana\.com/u);
});

