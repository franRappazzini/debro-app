import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import * as React from "react";
import { jsx, jsxs, Fragment } from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import { getI18n } from "../lib/i18n/index.mts";
import * as view from "../lib/portfolio/funds-view.mts";

const source = ts.transpileModule(readFileSync(new URL("../app/broker/wallet-session.tsx", import.meta.url), "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
const compiled = { exports: {} };
vm.runInNewContext(source, { process: { env: {} }, exports: compiled.exports, module: compiled, require: id => {
  if (id === "react") return React;
  if (id === "next/navigation") return {};
  if (id === "react/jsx-runtime") return { jsx, jsxs, Fragment };
  if (id === "@privy-io/react-auth") return { useModalStatus: () => ({ isOpen: false }), usePrivy: () => ({ user: { linkedAccounts: [] } }), useWalletActions: () => ({ getAction: async () => ({}), listActions: async () => ({ data: [] }) }) };
  if (id === "@privy-io/react-auth/solana") return { useWallets: () => ({ ready: true, wallets: [] }) };
  if (id === "./transfer-dialog") return { default: () => null };
  if (id.includes("transfer-preview")) return { withdrawAssets: () => [], withdrawAssociationValid: () => false };
  if (id.includes("data/queries")) return { privateJson: async () => ({}) };
  if (id.includes("data/wallet-pnl")) return { walletPnlBaseKey: wallet => ["private", "wallet-pnl", wallet] };
  if (id.includes("funding-preview")) return {};
  if (id === "@tanstack/react-query") return { useQuery: () => { throw Error("not mounted"); } };
  if (id.includes("portfolio.mts")) return {};
  if (id.includes("funds-view.mts")) return view;
  if (id.includes("i18n")) return { getI18n };
  if (id.includes("Button")) return { default: ({ children, ...props }) => jsx("button", { ...props, children }) };
  throw Error(id);
} });
const { WalletFunds, WalletSessionContext } = compiled.exports;
const wallet = { address: "synthetic", solLamports: "1250000000", usdcAvailableAtoms: "12345678", usdcTotalAtoms: "20000000" };
function render(state, selected = wallet) {
  return renderToStaticMarkup(jsx(WalletSessionContext, { value: { state, selected, wallets: [wallet], select() {} }, children: jsx(WalletFunds, {}) }));
}
test("fresh selected wallet shows exact separate funds and excludes frozen USDC", () => {
  const html = render("fresh");
  assert.match(html, /12\.345678 USDC/u); assert.match(html, /1\.25 SOL/u); assert.doesNotMatch(html, /20 USDC/u);
  assert.match(html, /disabled/u);
});
test("stale funds retain the last known balance with a warning and disabled deposits", () => {
  const html = render("stale");
  assert.match(html, /12\.345678 USDC/u);
  assert.match(html, /role="status">Wallet balances are stale/u);
  assert.match(html, /disabled/u);
});
test("unavailable, loading and unselected states omit funds and disable deposit", () => {
  for (const state of ["unavailable", "loading", "noWallet", "select"]) {
    const html = render(state); assert.doesNotMatch(html, /12\.345678|1\.25 SOL/u); assert.match(html, /disabled/u);
  }
});
test("successful zero is rendered rather than unavailable", () => {
  const html = render("fresh", { ...wallet, solLamports: "0", usdcAvailableAtoms: "0" });
  assert.match(html, /0 USDC/u); assert.match(html, /0 SOL/u);
});

test("cached wallet balances keep exact amounts and no normal-state explanation", () => {
  const html = render("cached");
  assert.match(html, /Cached USDC/u);
  assert.match(html, /12\.345678 USDC/u);
  assert.match(html, /1\.25 SOL/u);
  assert.match(html, /Wallet balances/u);
  assert.doesNotMatch(html, /Read-only balance|Wallet balances are stale|role="status"|Available USDC/u);
  assert.match(html, /disabled/u);
});
