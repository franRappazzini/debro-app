import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import * as helpers from "../lib/portfolio/funds-view.mts";
import * as funding from "../lib/portfolio/funding-preview.mts";

const source = ts.transpileModule(readFileSync(new URL("../app/broker/wallet-session.tsx", import.meta.url), "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
function harness({ mode = "development", flag = "true", sessionValid = true, rejectFunding = false, portfolio = {} } = {}) {
  let callback, calls = [], invalidations = [], state = [];
  const react = { createContext: () => ({}), useContext: () => null, useEffect: () => {}, useState: initial => { const value = typeof initial === "function" ? initial() : initial; return [value, next => state.push(next)]; } };
  const query = { data: { associatedWallets: ["owned"], walletBalances: [{ address: "owned", solLamports: "1", usdcAvailableAtoms: "0" }], walletCount: 1, fetchedAt: 1000, ...portfolio }, isError: false };
  const compiled = { exports: {} };
  vm.runInNewContext(source, { exports: compiled.exports, module: compiled, process: { env: { NODE_ENV: mode, NEXT_PUBLIC_PRIVY_FUNDING_PREVIEW: flag } }, Date: { now: () => 1000 }, window: { location: { hostname: "localhost" } }, require: id => {
    if (id === "react") return react;
    if (id === "react/jsx-runtime") return { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) };
    if (id === "@tanstack/react-query") return { useQuery: () => query, useQueryClient: () => ({ invalidateQueries: value => { invalidations.push(value); return Promise.resolve(); } }) };
    if (id === "@privy-io/react-auth/solana") return { useFundWallet: options => { callback = options.onUserExited; return { fundWallet: async request => { calls.push(request); if (rejectFunding) throw Error("synthetic SDK error"); } }; } };
    if (id.includes("funding-preview")) return funding;
    if (id.includes("funds-view")) return helpers;
    if (id.includes("data/portfolio")) return { portfolioOptions: { queryKey: ["private", "portfolio"] } };
    if (id.includes("i18n")) return { getI18n: () => ({ t: key => key }) };
    if (id.includes("Button")) return { default: () => null };
    throw Error(id);
  } });
  const element = compiled.exports.WalletSession({ children: null, sessionValid, expiresAt: 10 });
  return { wallet: element.props.value, exit: () => callback(), calls, invalidations, state, query };
}
test("shared handler invokes Devnet manual funding and exit invalidates existing portfolio query", async () => {
  const h = harness(); assert.equal(h.wallet.canFund, true); await h.wallet.openFunding();
  assert.equal(h.calls.length, 1); assert.equal(h.calls[0].address, "owned"); assert.equal(h.calls[0].options.chain, "solana:devnet");
  h.exit(); assert.equal(JSON.stringify(h.invalidations[0]), JSON.stringify({ queryKey: ["private", "portfolio"] }));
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

test("Mainnet wallet balances reflect provider observation age independently of retrieval", () => {
  assert.equal(harness({ portfolio: { cluster: "mainnet", indexedAt: 999 } }).wallet.state, "fresh");
  const stale = harness({ portfolio: { cluster: "mainnet", indexedAt: -59_000 } }).wallet;
  assert.equal(stale.state, "stale");
  assert.equal(stale.selected.address, "owned");
  assert.equal(harness({ portfolio: { cluster: "mainnet", indexedAt: null } }).wallet.state, "stale");
});
