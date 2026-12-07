import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import * as helpers from "../lib/portfolio/funds-view.mts";
import * as funding from "../lib/portfolio/funding-preview.mts";

const source = ts.transpileModule(readFileSync(new URL("../app/broker/wallet-session.tsx", import.meta.url), "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
function harness({ mode = "development", flag = "true", sessionValid = true, rejectFunding = false, portfolio = {} } = {}) {
  let callback, calls = [], invalidations = [], state = [], queries = [];
  const react = { createContext: () => ({}), useContext: () => null, useEffect: () => {}, useRef: value => ({ current: value }), useState: initial => { const value = typeof initial === "function" ? initial() : initial; return [value, next => state.push(next)]; } };
  const query = { data: { associatedWallets: ["owned"], walletBalances: [{ address: "owned", solLamports: "1", usdcAvailableAtoms: "0" }], walletCount: 1, fetchedAt: 1000, associationVerifiedAt: 1000, ...portfolio }, isError: false };
  const compiled = { exports: {} };
  vm.runInNewContext(source, { exports: compiled.exports, module: compiled, process: { env: { NODE_ENV: mode, NEXT_PUBLIC_PRIVY_FUNDING_PREVIEW: flag } }, Date: { now: () => 1000 }, navigator: { clipboard: { writeText: async value => { calls.push({ copied: value }); } } }, window: { location: { hostname: "localhost" } }, require: id => {
    if (id === "next/navigation") return { usePathname: () => "/" };
    if (id === "react") return react;
    if (id === "react/jsx-runtime") return { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) };
    if (id === "@tanstack/react-query") return { useQuery: options => { queries.push(options); return query; }, useQueryClient: () => ({ invalidateQueries: value => { invalidations.push(value); return Promise.resolve(); } }) };
    if (id === "@privy-io/react-auth/solana") return { useFundWallet: options => { callback = options?.onUserExited; return { fundWallet: async request => { calls.push(request); if (rejectFunding) throw Error("synthetic SDK error"); } }; } };
    if (id.includes("funding-preview")) return funding;
    if (id.includes("funds-view")) return helpers;
    if (id.includes("data/portfolio")) return { portfolioRoute: () => true, associationValidityMs: 120_000, associationOptions: {}, selectedPortfolioOptions: () => ({ queryKey: ["private", "portfolio"] }), portfolioOptions: { queryKey: ["private", "portfolio"] } };
    if (id.includes("i18n")) return { getI18n: () => ({ t: key => key }) };
    if (id.includes("Button")) return { default: () => null };
    throw Error(id);
  } });
  const element = compiled.exports.WalletSession({ children: null, sessionValid, expiresAt: 10 });
  return { wallet: element.props.value, exit: () => callback?.(), calls, invalidations, state, query, queries };
}
test("wallet association revalidates while portfolio balances do not poll", () => {
  const { queries } = harness();
  assert.equal(queries[0].refetchInterval, 110_000);
  assert.equal(queries[1].refetchInterval, undefined);
});
test("shared handler invokes Devnet manual funding and SDK exit does not refresh balances", async () => {
  const h = harness(); assert.equal(h.wallet.canFund, true); await h.wallet.openFunding();
  assert.equal(h.calls.length, 1); assert.equal(h.calls[0].address, "owned"); assert.equal(h.calls[0].options.chain, "solana:devnet");
  h.exit(); assert.equal(h.invalidations.length, 0);
});
test("deployed or invalid session never invokes the funding SDK", async () => {
  for (const options of [{ mode: "production" }, { flag: "false" }, { sessionValid: false }]) {
    const h = harness(options); assert.equal(h.wallet.canFund, false); await h.wallet.openFunding(); assert.equal(h.calls.length, 0);
  }
});

test("SDK errors are contained and removed wallet association cannot open funding", async () => {
  const rejected = harness({ rejectFunding: true });
  await rejected.wallet.openFunding(); assert.equal(rejected.state.at(-1), true);
  const removed = harness(); removed.query.data.associatedWallets = [];
  await removed.wallet.openFunding(); assert.equal(removed.calls.length, 0);
});

test("stale indexed balances do not disable copying an independently verified wallet", async () => {
  const stale = harness({ portfolio: { cluster: "mainnet", indexedAt: -179_000 } }).wallet;
  assert.equal(stale.state, "stale");
  assert.equal(stale.selected.address, "owned");
  assert.equal(stale.canCopy, true);
  assert.equal(await stale.copySelected(), "copied");
  assert.equal(harness({ portfolio: { cluster: "mainnet", indexedAt: null } }).wallet.canCopy, true);
  const unavailable = harness({ portfolio: { cluster: "mainnet", fundsStatus: "unavailable", walletBalances: [] } }).wallet;
  assert.equal(unavailable.state, "unavailable");
  assert.equal(unavailable.selected.address, "owned");
  assert.equal(unavailable.canCopy, true);
  assert.equal(harness({ sessionValid: false, portfolio: { cluster: "mainnet", indexedAt: null } }).wallet.canCopy, false);
  assert.equal(harness({ portfolio: { cluster: "mainnet", associationVerifiedAt: -119_000 } }).wallet.canCopy, false);
});

test("ticket requests independent RPC balance evidence when the indexer is unavailable", async () => {
  const wallet = harness({ portfolio: { cluster: "mainnet", fundsStatus: "unavailable", walletBalances: [] } }).wallet;
  const source = ts.transpileModule(readFileSync(new URL("../app/broker/investment-order.tsx", import.meta.url), "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const compiled = { exports: {} };
  let query, requested, refreshes = 0;
  vm.runInNewContext(source, { exports: compiled.exports, module: compiled,
    process: { env: { NEXT_PUBLIC_DEBRO_CANARY: "true" } }, URLSearchParams,
    require: id => {
      if (id === "react/jsx-runtime") return { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) };
      if (id === "@tanstack/react-query") return { useQuery: options => { query = options; return { refetch: async () => { refreshes++; } }; } };
      if (id === "./wallet-session") return { useWalletSession: () => wallet };
      if (id.includes("data/queries")) return { privateJson: async path => { requested = path; return {}; } };
      if (id.includes("investment-preview")) return { createInvestmentQuoteReader: () => () => {} };
      return {};
    },
  });
  const order = compiled.exports.default({ asset: { assetId: "aaplx", mint: "mint", tokenProgram: "program", decimals: 8 }, logo: null });
  assert.equal(query.enabled, true);
  assert.equal(query.refetchInterval, undefined);
  await query.queryFn({ signal: new AbortController().signal });
  assert.equal(requested, "/api/trading/canary-balance?wallet=owned&assetId=aaplx");
  order.props.refreshBalance();
  assert.equal(refreshes, 1);
});
