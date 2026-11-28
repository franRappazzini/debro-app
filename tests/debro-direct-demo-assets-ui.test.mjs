/**
 * Render the real Demo Assets section with only React, the query hook and the
 * wallet adapter mocked. Proves the Home/Portfolio UI is wallet-scoped, never
 * invents balances, never shows demo assets as Mainnet, and links correctly.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import vm from "node:vm";
import { jsx as realJsx, jsxs as realJsxs, Fragment } from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import { getI18n } from "../lib/i18n/index.mts";

const walletA = "F32MTtH3AUvN3tkC4ubCFqzzNiYUbp2vw2ZdWmJ8RRVf";
const walletB = "976z3xF7CaYHm5ayY1sPSVDKH8RS48jAji12sGdeq3e8";

function token(symbol, balance, exists = true) {
  return {
    symbol, mint: `mint-${symbol}`, associatedTokenAccount: `ata-${symbol}`, exists,
    balance, balanceDisplay: balance === null || !exists ? null
      : (BigInt(balance) / 1_000_000n).toString(),
  };
}

function snapshot(owner, { dstock = "2000000", dusdc = "20000000", lamports = "50000000", exists = true } = {}) {
  return {
    network: "devnet", genesisHash: "g", checkedAt: "now", market: {}, orders: [],
    walletAddress: owner, lamports,
    tokens: [token("dSTOCK", dstock, exists), token("dUSDC", dusdc, exists)], onboarding: null, error: null,
  };
}

/**
 * Transpile and render the real component. `walletState` drives the wallet
 * adapter; `query` is the observed result of the shared demo query.
 */
function load({ walletState, query }) {
  const source = ts.transpileModule(
    readFileSync(new URL("../app/design-preview/demo-assets.tsx", import.meta.url), "utf8"),
    { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
  ).outputText;
  const compiled = { exports: {} };
  const slots = [];
  const effects = [];
  const captured = [];
  let hookIndex = 0;
  const react = {
    useState(initial) {
      const index = hookIndex++;
      if (slots[index] === undefined) slots[index] = { value: initial };
      const slot = slots[index];
      return [slot.value, (next) => { slot.value = typeof next === "function" ? next(slot.value) : next; }];
    },
    useEffect(fn) { hookIndex++; effects.push({ fn, cleanup: undefined }); return undefined; },
    useCallback(fn) { hookIndex++; return fn; },
  };
  const record = (jsx, tag, props, key) => { captured.push({ type: tag, props }); return jsx(tag, props, key); };
  const jsxRuntime = {
    jsx: (type, props, key) => record(realJsx, type, props, key),
    jsxs: (type, props, key) => record(realJsxs, type, props, key),
    Fragment,
  };
  vm.runInNewContext(source, {
    exports: compiled.exports, module: compiled, Error, Date, CustomEvent: class {},
    window: { addEventListener() {}, removeEventListener() {} },
    require(name) {
      if (name === "react") return react;
      if (name === "react/jsx-runtime") return jsxRuntime;
      if (name.includes("i18n")) return { getI18n };
      if (name === "next/link") {
        return { default: ({ href, children, ...rest }) => jsxRuntime.jsx("a", { href, ...rest, children }) };
      }
      if (name === "@tanstack/react-query") {
        return { useQuery: () => ({ ...query, refetch: () => {} }) };
      }
      if (name.includes("privy-adapter")) return { useDirectWallet: () => walletState };
      if (name.includes("lib/data/demo-assets.mts")) {
        return { demoAssetsOptions: (wallet) => ({ queryKey: ["demo-assets", wallet] }), DEMO_ASSETS_CHANGED: "changed" };
      }
      if (name.includes("lib/debro-direct/demo-assets.mts")) {
        return loadPureDemoAssets();
      }
      if (name === "./icons") return { default: ({ name }) => jsxRuntime.jsx("svg", { "data-icon": name }) };
      throw new Error(`Unexpected import: ${name}`);
    },
  });
  return {
    render(props = { variant: "full" }) {
      hookIndex = 0;
      effects.length = 0;
      captured.length = 0;
      return renderToStaticMarkup(realJsx(compiled.exports.default, props));
    },
  };
}

/** The real pure module, compiled to CommonJS so the component shares its logic. */
let pure;
function loadPureDemoAssets() {
  if (pure) return pure;
  const source = ts.transpileModule(
    readFileSync(new URL("../lib/debro-direct/demo-assets.mts", import.meta.url), "utf8"),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
  ).outputText;
  const compiled = { exports: {} };
  const format = (atoms, decimals) => {
    if (typeof atoms !== "string" || !/^\d+$/u.test(atoms)) return null;
    const padded = atoms.padStart(decimals + 1, "0");
    const whole = padded.slice(0, padded.length - decimals);
    const fraction = padded.slice(padded.length - decimals).replace(/0+$/u, "");
    return `${whole}${fraction ? `.${fraction}` : ""}`;
  };
  vm.runInNewContext(source, {
    exports: compiled.exports, module: compiled, BigInt,
    require(name) {
      if (name.includes("view.mts")) return { formatAtomsDisplay: format };
      throw new Error(`Unexpected pure import: ${name}`);
    },
  });
  pure = compiled.exports;
  return pure;
}

const connected = (address) => ({
  ready: true, authenticated: true, availability: "available", selected: { address }, wallets: [{ address }],
});
const queryData = (data) => ({ data, isError: false, isFetching: false, dataUpdatedAt: 1_800_000_000_000 });

test("a funded wallet shows dSTOCK, dUSDC and SOL as available balances", () => {
  const ui = load({ walletState: connected(walletA), query: queryData(snapshot(walletA)) });
  const html = ui.render();
  assert.match(html, /Demo Assets/u);
  assert.match(html, /DeBro Demo — dSTOCK/u);
  assert.match(html, /Demo USD Coin — dUSDC/u);
  assert.match(html, /Devnet SOL — Network fees/u);
  // Exact available amounts, not valuations or invented prices.
  assert.match(html, /<strong>2<\/strong>/u);
  assert.match(html, /<strong>20<\/strong>/u);
  assert.match(html, /<strong>0\.05<\/strong>/u);
  // The required label is "Demo USD Coin — dUSDC"; no price or valuation may appear.
  assert.doesNotMatch(html, /\$|price|valuation|Market value/iu);
  assert.doesNotMatch(html, /Mainnet/iu, "demo assets are never presented as Mainnet");
});

test("the empty state is explicit before the user claims funds", () => {
  const ui = load({
    walletState: connected(walletA),
    query: queryData(snapshot(walletA, { dstock: "0", dusdc: "0", lamports: "0" })),
  });
  const html = ui.render();
  assert.match(html, /No demo assets yet/u);
  assert.match(html, /Claim demo funds|Get demo funds/u);
  assert.match(html, /href="\/demo-tokens"/u);
});

test("balances from a different wallet are never rendered", () => {
  const ui = load({ walletState: connected(walletA), query: queryData(snapshot(walletB)) });
  const html = ui.render();
  assert.doesNotMatch(html, /<strong>2<\/strong>/u, "another wallet's balances must not leak");
  assert.match(html, /Reading demo balances/u);
});

test("no selected wallet shows a connect state, not balances", () => {
  const ui = load({
    walletState: { ready: true, authenticated: true, availability: "disconnected", selected: null, wallets: [] },
    query: queryData(null),
  });
  const html = ui.render();
  assert.match(html, /Connect a Solana wallet to view demo balances/u);
  assert.doesNotMatch(html, /<strong>/u);
});

test("a failed read preserves the last verified balances with a stale indication", () => {
  const ui = load({
    walletState: connected(walletA),
    query: { data: snapshot(walletA), isError: true, isFetching: false, dataUpdatedAt: 1_800_000_000_000 },
  });
  const html = ui.render();
  assert.match(html, /Devnet read failed/u);
  assert.match(html, /<strong>20<\/strong>/u, "verified balances stay visible while marked stale");
});

test("a failed read with no verified data shows an error and a retry, never fake zeros", () => {
  const ui = load({
    walletState: connected(walletA),
    query: { data: null, isError: true, isFetching: false, dataUpdatedAt: 0 },
  });
  const html = ui.render();
  assert.match(html, /Demo balances unavailable/u);
  assert.doesNotMatch(html, /<strong>/u);
  assert.match(html, /Refresh demo balances/u);
});

test("both variants exist and only the compact one links to the demo market", () => {
  const state = { walletState: connected(walletA), query: queryData(snapshot(walletA)) };
  const compact = load(state).render({ variant: "compact" });
  const full = load(state).render({ variant: "full" });
  assert.match(compact, /class="demo-assets demo-assets-compact"/u);
  assert.match(compact, /href="\/assets\/debro-demo"/u);
  assert.match(compact, /View demo assets/u);
  assert.match(full, /class="demo-assets demo-assets-full"/u);
  assert.match(full, /Refresh demo balances/u);
  for (const html of [compact, full]) {
    assert.doesNotMatch(html, /initialExpanded/u);
  }
});
