import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import * as helpers from "../lib/portfolio/funds-view.mts";
import * as funding from "../lib/portfolio/funding-preview.mts";
import { portfolioRefreshOptions } from "../lib/data/portfolio.mts";

const source = ts.transpileModule(readFileSync(new URL("../app/broker/wallet-session.tsx", import.meta.url), "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
function harness({ mode = "development", flag = "true", sessionValid = true, rejectFunding, portfolio = {}, mainnet = false, association = {}, rechecked, expiresAt = 10, associationUnavailable = false } = {}) {
  let callback, calls = [], invalidations = [], state = [], queries = [], diagnostics = [];
  const react = { createContext: () => ({}), useContext: () => null, useEffect: () => {}, useRef: value => ({ current: value }), useCallback: callback => callback, useMemo: factory => factory(), useState: initial => { const value = typeof initial === "function" ? initial() : initial; return [value, next => state.push(next)]; } };
  const associationQuery = { data: associationUnavailable ? undefined : { sessionScope: "scope", ...(mainnet ? { network: "mainnet", mainnetFunding: true } : {}), requestedAt: 990, expiresAt: 10 }, isError: false };
  const query = { data: { associatedWallets: ["owned"], walletBalances: [{ address: "owned", solLamports: "1", usdcAvailableAtoms: "0" }], walletCount: 1, fetchedAt: 1000, associationVerifiedAt: 1000, ...portfolio }, isError: false };
  if (associationQuery.data) Object.assign(associationQuery.data, { associatedWallets: query.data.associatedWallets, associationVerifiedAt: query.data.associationVerifiedAt }, association);
  const compiled = { exports: {} };
  vm.runInNewContext(source, { exports: compiled.exports, module: compiled, Error, console: { warn: (...args) => diagnostics.push(args) }, process: { env: { NODE_ENV: mode, NEXT_PUBLIC_PRIVY_FUNDING_PREVIEW: flag, NEXT_PUBLIC_DEBRO_CANARY: mainnet ? "true" : undefined } }, Date: { now: () => 1000 }, navigator: { clipboard: { writeText: async value => { calls.push({ copied: value }); } } }, window: { location: { hostname: "localhost" } }, require: id => {
    if (id === "next/navigation") return { usePathname: () => "/" };
    if (id === "react") return react;
    if (id === "react/jsx-runtime") return { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) };
    if (id === "@tanstack/react-query") return { useQuery: options => { queries.push(options); return queries.length === 1 ? associationQuery : query; }, useQueryClient: () => ({ fetchQuery: async options => { calls.push({ recheck: options.staleTime }); return rechecked ? rechecked(associationQuery.data) : associationQuery.data; }, invalidateQueries: value => { invalidations.push(value); return Promise.resolve(); } }) };
    if (id === "@privy-io/react-auth") return { useModalStatus: () => ({ isOpen: false }), usePrivy: () => ({ user: { linkedAccounts: [] } }), useWalletActions: () => ({ getAction: async () => ({}), listActions: async () => ({ data: [] }) }) };
    if (id === "@privy-io/react-auth/solana") return { useWallets: () => ({ ready: true, wallets: [] }), useFundWallet: options => { callback = options?.onUserExited; return { fundWallet: async request => { calls.push(request); if (rejectFunding) throw Error(rejectFunding); } }; } };
    if (id === "./transfer-dialog") return { default: () => null };
    if (id.includes("transfer-preview")) return { withdrawAssets: () => [], withdrawAssociationValid: () => false };
    if (id.includes("data/queries")) return { privateJson: async () => ({}) };
    if (id.includes("data/wallet-pnl")) return { walletPnlBaseKey: wallet => ["private", "wallet-pnl", wallet] };
    if (id.includes("funding-preview")) return funding;
    if (id.includes("funds-view")) return helpers;
    if (id.includes("data/portfolio")) return { portfolioRoute: () => true, associationValidityMs: 120_000, associationOptions: {}, portfolioRefreshOptions, selectedPortfolioOptions: () => ({ queryKey: ["private", "portfolio"] }), portfolioOptions: { queryKey: ["private", "portfolio"] }, refreshPortfolio: async (_client, wallet) => { calls.push({ refresh: wallet }); } };
    if (id.includes("i18n")) return { getI18n: () => ({ t: key => key }) };
    if (id.includes("Button")) return { default: () => null };
    throw Error(id);
  } });
  const element = compiled.exports.WalletSession({ children: null, sessionValid, expiresAt, sessionScope: "scope", walletLinkKey: "links" });
  return { wallet: element.props.value, exit: (params = {}) => callback?.({ address: "owned", chain: mainnet ? "solana:mainnet" : "solana:devnet", fundingMethod: "manual", ...params }), calls, invalidations, state, query, association: associationQuery, queries, diagnostics };
}
test("Mainnet waits for association before opening the portfolio query; Devnet reads independently", () => {
  const mainnet = harness({ mainnet: true, associationUnavailable: true });
  assert.equal(mainnet.queries[1].enabled, false);
  assert.equal(mainnet.queries[1].refetchInterval, undefined);
  const devnet = harness({ associationUnavailable: true });
  assert.equal(devnet.queries[1].enabled, true);
  const resolved = harness({ mainnet: true });
  assert.equal(resolved.queries[1].enabled, true);
  assert.ok(resolved.queries[1].refetchInterval > 0);
});

test("wallet association revalidates while Devnet portfolio balances do not poll", () => {
  const { queries } = harness();
  assert.equal(queries[0].refetchInterval, 110_000);
  assert.equal(queries[1].refetchInterval, undefined);
});
test("shared handler invokes Devnet manual funding and SDK exit refreshes the same active wallet", async () => {
  const h = harness(); assert.equal(h.wallet.canFund, true); await h.wallet.openFunding();
  assert.deepEqual(h.calls, [{ address: "owned", options: funding.devnetFundingOptions }]);
  assert.equal(h.calls[0].options.defaultFundingMethod, "manual");
  h.exit(); assert.deepEqual(h.calls.at(-1), { refresh: undefined });
});
test("deployed or invalid session never invokes the funding SDK", async () => {
  for (const options of [{ mode: "production" }, { flag: "false" }, { sessionValid: false }]) {
    const h = harness(options); assert.equal(h.wallet.canFund, false); await h.wallet.openFunding(); assert.equal(h.calls.length, 0);
  }
});

test("SDK errors are contained and removed wallet association cannot open funding", async () => {
  const rejected = harness({ rejectFunding: "synthetic SDK error" });
  await rejected.wallet.openFunding(); assert.equal(rejected.state.at(-1), "sdk-launch");
  assert.deepEqual(rejected.diagnostics, [["[deposit-funding]", "sdk-launch"]]);
  const removed = harness(); removed.association.data.associatedWallets = [];
  await removed.wallet.openFunding(); assert.equal(removed.calls.length, 0);
});

test("association aging keeps the selected wallet read visible but gates every action", () => {
  const h = harness({ mainnet: true, association: { mainnetWithdraw: true, requestedAt: -200_000 } });
  // The last read stays displayable instead of switching to loading/select.
  assert.equal(h.wallet.selected.address, "owned");
  assert.equal(h.wallet.state, "stale");
  assert.equal(h.wallet.canCopy, false);
  assert.equal(h.wallet.canFund, false);
  assert.equal(h.wallet.canWithdraw, false);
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

function renderTicket(canary) {
  const wallet = harness({ portfolio: { cluster: "mainnet", fundsStatus: "unavailable", walletBalances: [] } }).wallet;
  const source = ts.transpileModule(readFileSync(new URL("../app/broker/investment-order.tsx", import.meta.url), "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const compiled = { exports: {} };
  let query, requested, refreshes = 0;
  const effects = [];
  vm.runInNewContext(source, { exports: compiled.exports, module: compiled,
    process: { env: { NEXT_PUBLIC_DEBRO_CANARY: canary ? "true" : "false" } }, URLSearchParams,
    require: id => {
      if (id === "react/jsx-runtime") return { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) };
      if (id === "react") return { useEffect: effect => effects.push(effect), useRef: value => ({ current: value }), useState: initial => [typeof initial === "function" ? initial() : initial, () => {}] };
      if (id === "@tanstack/react-query") return { useQuery: options => { query = options; return { refetch: async () => { refreshes++; } }; } };
      if (id === "./wallet-session") return { useWalletSession: () => wallet };
      if (id.includes("data/queries")) return { privateJson: async path => { requested = path; return {}; } };
      if (id.includes("investment-preview")) return { createInvestmentQuoteReader: () => () => {} };
      return {};
    },
  });
  const order = compiled.exports.default({ asset: { assetId: "aaplx", mint: "mint", tokenProgram: "program", decimals: 8 }, logo: null });
  return { order, query: () => query, requested: () => requested, refreshes: () => refreshes, effects };
}

test("ticket requests independent RPC balance evidence when the indexer is unavailable", async () => {
  const ticket = renderTicket(true), query = ticket.query();
  assert.equal(query.enabled, true);
  assert.equal(query.refetchInterval, undefined);
  // Returning to the ticket re-reads the verified balance evidence; the order
  // path still revalidates it before use.
  assert.equal(query.refetchOnWindowFocus, true);
  assert.equal(query.refetchOnReconnect, true);
  await query.queryFn({ signal: new AbortController().signal });
  assert.equal(ticket.requested(), "/api/trading/canary-balance?wallet=owned&assetId=aaplx");
  for (const effect of ticket.effects) effect();
  assert.equal(ticket.refreshes(), 1);
  ticket.order.props.refreshBalance();
  assert.equal(ticket.refreshes(), 2);
});

test("ticket entry never re-reads balance evidence on Devnet", () => {
  const ticket = renderTicket(false);
  assert.equal(ticket.query().enabled, false);
  for (const effect of ticket.effects) effect();
  assert.equal(ticket.refreshes(), 0);
});

test("Mainnet native funding opens for unavailable or zero balances and refreshes on exit", async () => {
  for (const portfolio of [{ fundsStatus: "unavailable", walletBalances: [] }, {
    fundsStatus: "fresh", walletBalances: [{ address: "owned", solLamports: "0", usdcAvailableAtoms: "0" }],
  }]) {
    const h = harness({ mainnet: true, mode: "production", portfolio });
    assert.equal(h.wallet.canFund, true);
    await h.wallet.openFunding();
    assert.equal(h.calls.length, 2);
    assert.deepEqual(h.calls[0], { recheck: 0 });
    assert.equal(h.calls[1].address, "owned");
    assert.equal(h.calls[1].options, funding.mainnetFundingOptions);
    assert.equal(h.calls[1].options.defaultFundingMethod, undefined);
    assert.equal(h.queries[1].refetchInterval, portfolioRefreshOptions(true).refetchInterval);
    h.exit();
    assert.deepEqual(h.calls.at(-1), { refresh: "owned" });
  }
});

test("rapid repeated Mainnet clicks launch one native modal", async () => {
  const h = harness({ mainnet: true, mode: "production" });
  await Promise.all([h.wallet.openFunding(), h.wallet.openFunding(), h.wallet.openFunding()]);
  assert.equal(h.calls.filter(call => call.recheck !== undefined).length, 1);
  assert.equal(h.calls.filter(call => call.address !== undefined).length, 1);
});

test("Mainnet native funding requires selected wallet, active session, and protected Mainnet evidence", async () => {
  for (const options of [
    { sessionValid: false }, { expiresAt: 1 }, { association: { expiresAt: 1 } },
    { association: { sessionScope: "other-session" } }, { association: { network: "devnet" } },
    { association: { mainnetFunding: false } }, { association: { associatedWallets: [] } },
    { association: { associatedWallets: ["owned", "another"] } }, { association: { requestedAt: -119_000 } },
  ]) {
    const h = harness({ mainnet: true, ...options });
    assert.equal(h.wallet.canFund, false);
    await h.wallet.openFunding();
    assert.equal(h.calls.length, 0);
  }
});

test("Mainnet native funding stays closed if the verified association changes during recheck", async () => {
  for (const rechecked of [
    { associatedWallets: ["another"] }, { sessionScope: "other-session" }, { network: "devnet" }, { expiresAt: 1 },
    { requestedAt: -119_000 }, { associationVerifiedAt: NaN }, { associationVerifiedAt: null }, { requestedAt: 1001 },
  ]) {
    const h = harness({ mainnet: true, rechecked: data => ({ ...data, ...rechecked }) });
    await h.wallet.openFunding();
    assert.deepEqual(h.calls, [{ recheck: 0 }]);
    assert.equal(h.state.at(-1), "association-invalid");
  }
});

test("a fresh Mainnet association opens funding when the browser is behind the server clock", async () => {
  const h = harness({ mainnet: true, association: { associationVerifiedAt: 30_000, expiresAt: 60 },
    rechecked: data => ({ ...data, associationVerifiedAt: 30_100 }) });
  assert.equal(h.wallet.canFund, true);
  await h.wallet.openFunding();
  assert.equal(h.calls.length, 2);
  assert.deepEqual(h.calls[0], { recheck: 0 });
  assert.equal(h.calls[1].address, "owned");
  assert.equal(h.calls[1].options, funding.mainnetFundingOptions);
  assert.deepEqual(h.diagnostics, []);
  h.exit();
  assert.deepEqual(h.calls.at(-1), { refresh: "owned" });
});

test("a delayed response cannot use the phone's slower clock to extend the server session", async () => {
  const h = harness({ mainnet: true, rechecked: data => ({ ...data, associationVerifiedAt: 29_995, expiresAt: 30 }) });
  await h.wallet.openFunding();
  assert.deepEqual(h.calls, [{ recheck: 0 }]);
  assert.equal(h.state.at(-1), "association-invalid");
});

test("failed association recheck reports its stage and releases the latch without logging the error payload", async () => {
  let attempts = 0;
  const h = harness({ mainnet: true, rechecked: data => {
    if (++attempts === 1) throw Error("synthetic private payload");
    return data;
  } });
  await h.wallet.openFunding();
  assert.deepEqual(h.calls, [{ recheck: 0 }]);
  assert.equal(h.state.at(-1), "association-request");
  assert.deepEqual(h.diagnostics, [["[deposit-funding]", "association-request"]]);
  await h.wallet.openFunding();
  assert.equal(h.state.at(-1), null);
  assert.equal(h.calls.at(-1).address, "owned");
});

test("Privy's missing Solana funding configuration has a fixed diagnostic code", async () => {
  const h = harness({ mainnet: true, rejectFunding: "Wallet funding is not enabled" });
  await h.wallet.openFunding();
  assert.equal(h.state.at(-1), "sdk-funding-disabled");
  assert.deepEqual(h.diagnostics, [["[deposit-funding]", "sdk-funding-disabled"]]);
});

test("stale modal exit cannot refresh another wallet, session, chain or removed association", async () => {
  const cases = [
    h => h.exit({ address: "another", chain: "solana:mainnet" }),
    h => { h.association.data.associatedWallets = []; h.exit(); },
    h => { h.association.data.sessionScope = "other-session"; h.exit(); },
    h => { h.association.data.expiresAt = 1; h.exit(); },
    h => { h.association.data.mainnetFunding = false; h.exit(); },
    h => h.exit({ address: "owned", chain: "solana:devnet" }),
    h => h.exit({ fundingMethod: null }),
  ];
  for (const stale of cases) {
    const h = harness({ mainnet: true, mode: "production" });
    await h.wallet.openFunding();
    stale(h);
    assert.equal(h.calls.some(call => call.refresh !== undefined), false);
  }
});
