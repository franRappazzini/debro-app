import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import * as helpers from "../lib/portfolio/funds-view.mts";
import * as funding from "../lib/portfolio/funding-preview.mts";
import * as transfer from "../lib/portfolio/transfer-preview.mts";

const source = ts.transpileModule(readFileSync(new URL("../app/broker/wallet-session.tsx", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText;

function find(node, predicate) {
  if (!node || typeof node !== "object") return null;
  if (predicate(node)) return node;
  const children = node.props?.children;
  for (const child of Array.isArray(children) ? children : [children]) {
    const found = find(child, predicate);
    if (found) return found;
  }
  return null;
}

function harness({ withdraw = true, embedded = true, mainnet = true, sessionValid = true, rejectPortfolio = false,
  rejectCapacity = false, capacity = { pendingOrders: false }, rechecked, portfolio: portfolioPatch = {}, association: associationPatch = {},
  connected = true,
  } = {}) {
  const now = 100_000;
  const hooks = [];
  const effectIndices = new Set();
  let index = 0, pending = [];
  const fetchRequests = [], capacityRequests = [], refreshCalls = [], invalidations = [], connectCalls = [];
  const depsEqual = (a, b) => !!a && !!b && a.length === b.length && a.every((value, i) => Object.is(value, b[i]));
  const react = {
    createContext: () => ({}),
    useContext: () => null,
    useRef: value => { const i = index++; if (!(i in hooks)) hooks[i] = { current: value }; return hooks[i]; },
    useState: initial => { const i = index++; if (!(i in hooks)) hooks[i] = typeof initial === "function" ? initial() : initial;
      return [hooks[i], next => { hooks[i] = typeof next === "function" ? next(hooks[i]) : next; }]; },
    useCallback: callback => { index++; return callback; },
    useMemo: factory => { index++; return factory(); },
    useEffect: (callback, deps) => { const i = index++; const changed = !hooks[i] || !depsEqual(hooks[i].deps, deps);
      if (changed) hooks[i] = { deps, callback, cleanup: undefined };
      effectIndices.add(i); pending.push({ i, changed }); },
  };
  const association = {
    sessionScope: "scope", network: "mainnet", mainnetFunding: true, mainnetWithdraw: withdraw,
    associationVerifiedAt: now - 1_000, requestedAt: now - 1_000, expiresAt: Math.floor(now / 1000) + 3600,
    associatedWallets: ["owned"], ...associationPatch,
  };
  const portfolio = {
    associatedWallets: ["owned"], walletCount: 1, fetchedAt: now, associationVerifiedAt: now,
    fundsStatus: "fresh", positionsStatus: "fresh", fundsFetchedAt: now, positions: [], tokenAccounts: [],
    walletBalances: [{ address: "owned", solLamports: "1500000000", usdcTotalAtoms: "2500000", usdcAvailableAtoms: "2500000" }],
    ...portfolioPatch,
  };
  const user = { id: "fixture-user", linkedAccounts: embedded
    ? [{ type: "wallet", chainType: "solana", address: "owned", walletClientType: "privy", id: "privy-wallet-id", userCanSign: true }]
    : [{ type: "wallet", chainType: "solana", address: "owned", walletClientType: "phantom", userCanSign: true }] };
  const compiled = { exports: {} };
  vm.runInNewContext(source, {
    exports: compiled.exports, module: compiled, Date: { now: () => now }, AbortSignal, console: { warn: () => {} },
    process: { env: { NODE_ENV: "production", NEXT_PUBLIC_DEBRO_CANARY: mainnet ? "true" : undefined } },
    navigator: { clipboard: { writeText: async () => {} } },
    window: { location: { hostname: "localhost" }, setInterval: () => 0, clearInterval: () => {},
      setTimeout: callback => { queueMicrotask(callback); return 0; }, clearTimeout: () => {},
      addEventListener: () => {}, removeEventListener: () => {} },
    document: { visibilityState: "visible", addEventListener: () => {}, removeEventListener: () => {} },
    require: id => {
      if (id === "next/navigation") return {};
      if (id === "react") return react;
      if (id === "react/jsx-runtime") return { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }), Fragment: "fragment" };
      if (id === "@tanstack/react-query") return {
        useQuery: options => options.queryKey?.[0] === "association"
          ? { data: association, isError: false, dataUpdatedAt: now }
          : { data: portfolio, isError: false, dataUpdatedAt: now },
        useQueryClient: () => ({
          getQueryData: () => portfolio,
          fetchQuery: async options => {
            fetchRequests.push(options.queryKey?.[0]);
            if (options.queryKey?.[0] === "association") return rechecked ? rechecked(association) : association;
            if (rejectPortfolio) throw new Error("synthetic portfolio failure");
            return portfolio;
          },
          invalidateQueries: value => { invalidations.push(value); return Promise.resolve(); }, resetQueries: async () => {},
        }),
      };
      if (id === "@privy-io/react-auth") return {
        useModalStatus: () => ({ isOpen: false }),
        usePrivy: () => ({ user, connectWallet: options => connectCalls.push(options) }),
      };
      if (id === "@privy-io/react-auth/solana") return {
        useFundWallet: () => ({ fundWallet: async () => {} }),
        useWallets: () => ({ ready: true, wallets: connected ? [{ address: "owned", standardWallet: { name: "fixture" } }] : [] }),
      };
      if (id === "./transfer-dialog") return { default: props => ({ type: "TransferDialog", props }) };
      if (id.includes("funding-preview")) return funding;
      if (id.includes("transfer-preview")) return transfer;
      if (id.includes("data/wallet-pnl")) return { walletPnlBaseKey: wallet => ["private", "wallet-pnl", wallet] };
      if (id.includes("data/queries")) return { privateJson: async url => { capacityRequests.push(url);
        if (rejectCapacity) throw new Error("synthetic capacity failure"); return capacity; } };
      if (id.includes("funds-view")) return helpers;
      if (id.includes("data/portfolio")) return {
        associationValidityMs: 120_000, associationOptions: { queryKey: ["association"] },
        portfolioRefreshOptions: () => ({}),
        selectedPortfolioOptions: wallet => ({ queryKey: ["portfolio", wallet] }), portfolioOptions: { queryKey: ["portfolio"] },
        refreshPortfolio: async (_client, wallet) => { refreshCalls.push(wallet); return portfolio; },
      };
      if (id.includes("i18n")) return { getI18n: () => ({ t: key => key }) };
      if (id.includes("Button")) return { default: props => ({ type: "Button", props }) };
      throw Error(id);
    },
  });
  const session = { sessionValid, expiresAt: Math.floor(now / 1000) + 3600, sessionScope: "scope", walletLinkKey: "links" };
  let element;
  function flush() {
    index = 0;
    element = compiled.exports.WalletSession({ children: null, ...session });
    const run = pending; pending = [];
    for (const { i, changed } of run) {
      if (!changed) continue;
      const hook = hooks[i];
      if (hook.cleanup) hook.cleanup();
      hook.cleanup = hook.callback();
    }
    return element;
  }
  flush();
  const wallet = () => element.props.value;
  const dialog = () => find(element, node => typeof node.props?.onExit === "function" && node.props && "walletId" in node.props);
  return { flush, wallet, dialog, fetchRequests, capacityRequests, refreshCalls, invalidations, connectCalls, association, portfolio, session,
    exit: outcome => { const props = dialog()?.props; assert.ok(props, "dialog is open"); props.onExit(outcome); flush(); } };
}

test("transfers launch for embedded and external selected wallets after the same server checks", async () => {
  for (const embedded of [true, false]) {
    const h = harness({ embedded });
    assert.equal(h.wallet().canWithdraw, true);
    await h.wallet().openWithdraw();
    h.flush();
    assert.deepEqual(h.fetchRequests, ["association", "portfolio"]);
    assert.deepEqual(h.capacityRequests, ["/api/trading/transfer-capacity?wallet=owned"]);
    const props = h.dialog().props;
    assert.equal(props.address, "owned");
    assert.equal(props.walletId, embedded ? "privy-wallet-id" : null);
    assert.deepEqual(props.assets.map(asset => asset.symbol), ["USDC", "SOL"]);
    await h.wallet().openWithdraw();
    assert.deepEqual(h.fetchRequests, ["association", "portfolio"]);
  }
});

test("transfers stay unavailable without the enabled capability, Mainnet or a valid session", () => {
  for (const options of [{ withdraw: false }, { mainnet: false }, { sessionValid: false }]) {
    const h = harness(options);
    assert.equal(h.wallet().canWithdraw, false, JSON.stringify(options));
  }
});

test("a selected external wallet without a connected standard wallet still opens with reconnect", async () => {
  const h = harness({ embedded: false, connected: false });
  await h.wallet().openWithdraw(); h.flush();
  assert.equal(h.dialog().props.connectedWallet, null);
  h.dialog().props.reconnect();
  assert.equal(h.connectCalls.length, 1);
});

test("a stale, rechecked or removed association never opens the dialog", async () => {
  for (const options of [
    { association: { requestedAt: -30_000 } },
    { rechecked: data => ({ ...data, associatedWallets: ["other"] }) },
    { rechecked: data => ({ ...data, sessionScope: "other" }) },
    { rechecked: data => ({ ...data, expiresAt: 1 }) },
    { rechecked: data => ({ ...data, mainnetWithdraw: false }) },
  ]) {
    const h = harness(options);
    await h.wallet().openWithdraw();
    h.flush();
    assert.equal(h.dialog(), null, JSON.stringify(options));
  }
});

test("unavailable balances, capacity failure or pending orders keep the dialog closed with a reason", async () => {
  for (const [options, message] of [
    [{ rejectPortfolio: true }, "wallet.withdrawBalancesUnavailable"],
    [{ rejectCapacity: true }, "wallet.withdrawProviderUnavailable"],
    [{ capacity: { pendingOrders: true } }, "wallet.withdrawPendingOrder"],
    [{ portfolio: { walletBalances: [], fundsStatus: "unavailable" } }, "wallet.withdrawBalancesUnavailable"],
    [{ portfolio: { fundsStatus: "stale" } }, "wallet.withdrawBalancesUnavailable"],
  ]) {
    const h = harness(options);
    await h.wallet().openWithdraw();
    h.flush();
    assert.equal(h.dialog(), null);
    assert.ok(find(h.flush(), node => node.props?.children === message), message);
  }
});

test("a wallet switch while the dialog is open stops rendering it", async () => {
  const h = harness();
  await h.wallet().openWithdraw(); h.flush();
  assert.ok(h.dialog());
  h.association.associatedWallets.push("other");
  h.portfolio.walletBalances.push({ address: "other", solLamports: "0", usdcTotalAtoms: "0", usdcAvailableAtoms: "0" });
  h.flush();
  h.wallet().select("other");
  h.flush();
  assert.equal(h.dialog(), null);
});

test("the pre-invocation recheck re-verifies association, balance and reservations", async () => {
  const capacity = { pendingOrders: false };
  const h = harness({ capacity });
  await h.wallet().openWithdraw(); h.flush();
  const request = { key: "usdc", atoms: "2500000" };
  assert.equal(await h.dialog().props.recheck(request), "ok");
  assert.equal(await h.dialog().props.recheck({ key: "usdc", atoms: "2500001" }), "balance");
  capacity.pendingOrders = true;
  assert.equal(await h.dialog().props.recheck(request), "busy");
  capacity.pendingOrders = false;
  h.portfolio.fundsStatus = "stale";
  assert.equal(await h.dialog().props.recheck(request), "unavailable");
  h.portfolio.fundsStatus = "fresh";
  h.association.associatedWallets = [];
  assert.equal(await h.dialog().props.recheck(request), "wallet");
  h.association.associatedWallets = ["owned"];
  const recheck = h.dialog().props.recheck;
  h.session.sessionScope = "other";
  h.flush();
  // The dialog is removed by the session change; the captured callback still
  // observes the latest launch state and refuses the launch.
  assert.equal(h.dialog(), null);
  assert.equal(await recheck(request), "session");
});

test("exit refreshes once for the launched wallet only when an action may have moved funds", async () => {
  const h = harness();
  await h.wallet().openWithdraw(); h.flush();
  h.exit({ refreshPortfolio: false });
  assert.deepEqual(h.refreshCalls, []);
  await h.wallet().openWithdraw(); h.flush();
  h.exit({ refreshPortfolio: true });
  assert.deepEqual(h.refreshCalls, ["owned"]);
  assert.deepEqual(JSON.parse(JSON.stringify(h.invalidations)), [{ queryKey: ["private", "wallet-pnl", "owned"] }]);
  await h.wallet().openWithdraw(); h.flush();
  h.association.associatedWallets = [];
  h.exit({ refreshPortfolio: true });
  assert.deepEqual(h.refreshCalls, ["owned"]);
  assert.equal(h.invalidations.length, 1);
});

test("a settled transfer refreshes with bounded catch-up and invalidates P&L once", async () => {
  const h = harness();
  await h.wallet().openWithdraw(); h.flush();
  h.dialog().props.onSettled({ key: "usdc", atoms: "1" });
  // The fixture portfolio never reflects the debit, so catch-up is bounded to
  // three attempts and then stops instead of polling forever.
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(h.refreshCalls, ["owned", "owned", "owned"]);
  assert.deepEqual(JSON.parse(JSON.stringify(h.invalidations)), [{ queryKey: ["private", "wallet-pnl", "owned"] }]);
  h.exit({ refreshPortfolio: false });
  assert.equal(h.refreshCalls.length, 3);
});
