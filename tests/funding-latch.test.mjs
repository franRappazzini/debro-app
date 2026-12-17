import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import { mainnetAssociationFresh } from "../lib/portfolio/funding-preview.mts";

const source = ts.transpileModule(readFileSync(new URL("../app/broker/wallet-session.tsx", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText;

function harness({ mainnetReads = false, storage = new Map() } = {}) {
  const hooks = [];
  const effectIndices = new Set();
  let index = 0, pending = [];
  const fundingCalls = [], refreshCalls = [], stateWrites = [], timerDelays = [];
  const timers = new Map();
  let nextTimer = 1;
  let exitCallback = null;
  const modal = { isOpen: false };
  const deferred = { manual: false, reject: false, queue: [] };
  const requestKeys = [];
  const user = { id: "first", linkedAccounts: [] };
  let associationPending = mainnetReads;
  const session = { sessionValid: true, walletLinkKey: "links", sessionScope: "scope" };
  const depsEqual = (a, b) => !!a && !!b && a.length === b.length && a.every((value, i) => Object.is(value, b[i]));
  const react = {
    createContext: () => ({}),
    useContext: () => null,
    useRef: value => { const i = index++; if (!(i in hooks)) hooks[i] = { current: value }; return hooks[i]; },
    useState: initial => { const i = index++; if (!(i in hooks)) hooks[i] = typeof initial === "function" ? initial() : initial;
      return [hooks[i], next => { hooks[i] = typeof next === "function" ? next(hooks[i]) : next; stateWrites.push(hooks[i]); }]; },
    useCallback: callback => { index++; return callback; },
    useMemo: factory => { index++; return factory(); },
    useEffect: (callback, deps) => { const i = index++; const changed = !hooks[i] || !depsEqual(hooks[i].deps, deps);
      if (changed) hooks[i] = { deps, callback, cleanup: undefined };
      effectIndices.add(i);
      pending.push({ i, changed }); },
  };
  const now = Date.now();
  const association = {
    sessionScope: "scope", network: "mainnet", mainnetFunding: true,
    associationVerifiedAt: now - 1000, requestedAt: now - 1000, expiresAt: Math.floor(now / 1000) + 3600,
    associatedWallets: ["owned"],
  };
  const portfolio = {
    associatedWallets: ["owned"], walletBalances: [{ address: "owned", solLamports: "1", usdcAvailableAtoms: "0" }],
    walletCount: 1, fetchedAt: now, associationVerifiedAt: association.associationVerifiedAt,
    fundsStatus: "fresh", fundsFetchedAt: now, indexedAt: now,
  };
  const compiled = { exports: {} };
  vm.runInNewContext(source, {
    exports: compiled.exports, module: compiled, Date, clearInterval: () => {}, console: { warn: () => {} },
    process: { env: { NODE_ENV: "production", NEXT_PUBLIC_DEBRO_CANARY: "true", NEXT_PUBLIC_PRIVY_FUNDING_PREVIEW: "true" } },
    navigator: { clipboard: { writeText: async () => {} } },
    window: { localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) }, location: { hostname: "localhost" },
      setInterval: () => 0, clearInterval: () => {},
      setTimeout: (callback, delay) => { const id = nextTimer++; timers.set(id, callback); timerDelays.push(delay); return id; },
      clearTimeout: id => { timers.delete(id); },
      addEventListener: () => {}, removeEventListener: () => {} },
    document: { visibilityState: "visible", addEventListener: () => {}, removeEventListener: () => {} },
    require: id => {
      if (id === "next/navigation") return {};
      if (id === "react") return react;
      if (id === "react/jsx-runtime") return { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) };
      if (id === "@tanstack/react-query") return {
        useQuery: options => {
          if (options.refetchInterval) return { data: associationPending ? undefined : association, isError: false, dataUpdatedAt: Date.now() };
          if (mainnetReads) {
            if (options.enabled) requestKeys.push(options.queryKey[1] ?? null);
            return { data: undefined, isError: false };
          }
          return { data: portfolio, isError: false, dataUpdatedAt: Date.now() };
        },
        useQueryClient: () => ({
          cancelQueries: async () => {},
          fetchQuery: () => deferred.manual ? new Promise((resolve, reject) => deferred.queue.push(() => deferred.reject ? reject(new Error("synthetic")) : resolve(association))) : Promise.resolve(association),
          invalidateQueries: async () => {}, resetQueries: async () => {},
        }),
      };
      if (id === "@privy-io/react-auth") return { useModalStatus: () => ({ isOpen: modal.isOpen }), usePrivy: () => ({ user }), useWalletActions: () => ({ getAction: async () => ({}), listActions: async () => ({ data: [] }) }) };
      if (id === "@privy-io/react-auth/solana") return { useWallets: () => ({ ready: true, wallets: [] }), useFundWallet: options => {
        exitCallback = options?.onUserExited;
        return { fundWallet: async request => { fundingCalls.push(request); modal.isOpen = true; flush(); } };
      } };
      if (id === "./transfer-dialog") return { default: () => null };
      if (id.includes("transfer-preview")) return { withdrawAssets: () => [], withdrawAssociationValid: () => false };
      if (id.includes("data/queries")) return { privateJson: async () => ({}) };
      if (id.includes("funding-preview")) return { mainnetAssociationFresh, mainnetFundingOptions: { chain: "solana:mainnet" } };
      if (id.includes("funds-view")) return { selectedAddress: list => list[0]?.address ?? null, fundsFresh: () => true,
        portfolioDisplayFreshness: () => "fresh", formatAtoms: () => "0", copyAddress: async () => "copied" };
      if (id.includes("data/portfolio")) return {
        portfolioRoute: () => true, associationValidityMs: 120_000, associationOptions: { queryKey: ["association"] },
        portfolioRefreshOptions: () => ({}),
        selectedPortfolioOptions: address => ({ queryKey: ["portfolio", address] }), portfolioOptions: { queryKey: ["portfolio"] },
        refreshPortfolio: async (_client, wallet) => { refreshCalls.push(wallet); },
      };
      if (id === "@/app/auth/chain") return { useDevelopmentMainnetReads: () => mainnetReads };
      if (id.includes("i18n")) return { getI18n: () => ({ t: key => key }) };
      if (id.includes("Button")) return { default: () => null };
      throw Error(id);
    },
  });
  let wallet;
  function flush() {
    index = 0;
    const element = compiled.exports.WalletSession({ children: null,
      expiresAt: Math.floor(Date.now() / 1000) + 3600, ...session });
    wallet = element.props.value;
    const run = pending; pending = [];
    for (const { i, changed } of run) {
      if (!changed) continue;
      const hook = hooks[i];
      if (hook.cleanup) hook.cleanup();
      hook.cleanup = hook.callback();
    }
    return wallet;
  }
  function unmount() {
    for (const i of effectIndices) {
      const hook = hooks[i];
      if (hook?.cleanup) hook.cleanup();
      if (hook) hook.cleanup = undefined;
    }
  }
  function runTimers() {
    const callbacks = [...timers.values()];
    timers.clear();
    for (const callback of callbacks) callback();
  }
  wallet = flush();
  return { requestKeys, user, storage, verify: () => { associationPending = false; }, flush, unmount, runTimers, modal, fundingCalls, refreshCalls, stateWrites, deferred, session, association,
    pendingTimers: () => timers.size, timerDelays: () => timerDelays,
    exit: params => exitCallback?.({ address: "owned", chain: "solana:mainnet", fundingMethod: "manual", ...params }),
    get wallet() { return wallet; } };
}
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

test("closing the funding modal without an exit event releases the latch after the grace window", async () => {
  const h = harness();
  await h.wallet.openFunding(); await tick();
  assert.equal(h.fundingCalls.length, 1);
  h.modal.isOpen = false; h.flush();
  await h.wallet.openFunding(); await tick();
  assert.equal(h.fundingCalls.length, 1);
  h.runTimers();
  await h.wallet.openFunding(); await tick();
  assert.equal(h.fundingCalls.length, 2);
});

test("an already-open Privy modal that closes without an exit event releases the latch after the grace window", async () => {
  const h = harness();
  h.modal.isOpen = true; h.flush();
  await h.wallet.openFunding(); await tick();
  assert.equal(h.fundingCalls.length, 1);
  h.modal.isOpen = false; h.flush();
  await h.wallet.openFunding(); await tick();
  assert.equal(h.fundingCalls.length, 1);
  h.runTimers();
  await h.wallet.openFunding(); await tick();
  assert.equal(h.fundingCalls.length, 2);
});

test("an unrelated modal closing during the server recheck cannot release the launch latch", async () => {
  const h = harness();
  h.deferred.manual = true;
  const first = h.wallet.openFunding();
  h.modal.isOpen = true; h.flush();
  h.modal.isOpen = false; h.flush();
  h.deferred.queue.splice(0).forEach(resolve => resolve());
  await first; await tick();
  assert.equal(h.fundingCalls.length, 1);
  h.deferred.manual = false;
  await h.wallet.openFunding(); await tick();
  assert.equal(h.fundingCalls.length, 1);
});

test("a late exit from another wallet cannot clear the active launch", async () => {
  const h = harness();
  await h.wallet.openFunding(); await tick();
  h.exit({ address: "another" });
  assert.deepEqual(h.refreshCalls, []);
  await h.wallet.openFunding(); await tick();
  assert.equal(h.fundingCalls.length, 1);
});

test("a late exit from the active launch is absorbed during the grace window", async () => {
  const h = harness();
  await h.wallet.openFunding(); await tick();
  h.modal.isOpen = false; h.flush();
  await h.wallet.openFunding(); await tick();
  assert.equal(h.fundingCalls.length, 1);
  h.exit();
  assert.deepEqual(h.refreshCalls, ["owned"]);
  await h.wallet.openFunding(); await tick();
  assert.equal(h.fundingCalls.length, 2);
});

test("a normal exit clears the latch and refreshes only the launched wallet", async () => {
  const h = harness();
  await h.wallet.openFunding(); await tick();
  h.exit();
  h.modal.isOpen = false; h.flush();
  assert.deepEqual(h.refreshCalls, ["owned"]);
  await h.wallet.openFunding(); await tick();
  assert.equal(h.fundingCalls.length, 2);
});

test("unmount during association verification does not launch funding", async () => {
  const h = harness();
  h.deferred.manual = true;
  const pending = h.wallet.openFunding();
  h.unmount();
  h.deferred.queue.splice(0).forEach(resolve => resolve());
  await pending; await tick();
  assert.equal(h.fundingCalls.length, 0);
});

test("unmount during a rejected association verification does not set an error", async () => {
  const h = harness();
  h.deferred.manual = true; h.deferred.reject = true;
  const pending = h.wallet.openFunding();
  h.unmount();
  h.deferred.queue.splice(0).forEach(run => run());
  await pending; await tick();
  assert.equal(h.fundingCalls.length, 0);
  assert.deepEqual(h.stateWrites, [null]);
});

test("a wallet selection or session change during the association request aborts the launch", async () => {
  for (const change of [
    h => { h.wallet.select("other"); },
    h => { h.session.sessionScope = "other"; h.flush(); },
    h => { h.session.sessionValid = false; h.flush(); },
    h => { h.session.walletLinkKey = "other"; h.flush(); },
    h => { h.session.expiresAt = 0; h.flush(); },
  ]) {
    const h = harness();
    h.deferred.manual = true;
    const pending = h.wallet.openFunding();
    h.association.associatedWallets.push("other");
    h.flush();
    change(h);
    h.deferred.queue.splice(0).forEach(resolve => resolve());
    await pending;
    assert.deepEqual(h.fundingCalls, []);
  }
});

test("a late exit after unmount cannot refresh", async () => {
  const h = harness();
  await h.wallet.openFunding(); await tick();
  h.unmount();
  h.exit();
  assert.deepEqual(h.refreshCalls, []);
});

test("a funding exit with no selected method clears the latch without a refresh", async () => {
  const h = harness();
  await h.wallet.openFunding(); await tick();
  h.exit({ fundingMethod: null });
  assert.deepEqual(h.refreshCalls, []);
  await h.wallet.openFunding(); await tick();
  assert.equal(h.fundingCalls.length, 2);
});

test("the modal-close grace timer is five seconds", async () => {
  const h = harness();
  await h.wallet.openFunding(); await tick();
  h.modal.isOpen = false; h.flush();
  assert.deepEqual(h.timerDelays(), [5_000]);
});

test("reopening the modal cancels the pending release timer", async () => {
  const h = harness();
  await h.wallet.openFunding(); await tick();
  h.modal.isOpen = false; h.flush();
  assert.equal(h.pendingTimers(), 1);
  h.modal.isOpen = true; h.flush();
  assert.equal(h.pendingTimers(), 0);
  await h.wallet.openFunding(); await tick();
  assert.equal(h.fundingCalls.length, 1);
});

test("unmount clears a pending release timer", async () => {
  const h = harness();
  await h.wallet.openFunding(); await tick();
  h.modal.isOpen = false; h.flush();
  assert.equal(h.pendingTimers(), 1);
  h.unmount();
  assert.equal(h.pendingTimers(), 0);
});

function linkedWallets(fixture, addresses, embedded = []) {
  fixture.session.walletLinkKey = addresses.join(",");
  fixture.user.linkedAccounts = addresses.map(address => ({
    type: "wallet", chainType: "solana", address,
    connectorType: embedded.includes(address) ? "embedded" : "injected",
    walletClientType: embedded.includes(address) ? "privy" : "external",
  }));
}

test("Development Mainnet login waits for verification then opens only the sole wallet query", () => {
  const fixture = harness({ mainnetReads: true });
  linkedWallets(fixture, ["owned", "client-only"]);
  assert.equal(fixture.flush().state, "loading");
  assert.deepEqual(fixture.requestKeys, []);
  fixture.verify();
  const selected = fixture.flush();
  assert.equal(selected.selected.address, "owned");
  assert.equal(selected.state, "loading");
  assert.deepEqual(fixture.requestKeys, ["owned"]);
});

test("Development Mainnet prefers a unique embedded wallet and restores a manual choice on reload", () => {
  const storage = new Map();
  for (const expected of ["embedded", "external"]) {
    const fixture = harness({ mainnetReads: true, storage });
    fixture.association.associatedWallets = ["external", "embedded"];
    linkedWallets(fixture, ["external", "embedded"], ["embedded"]);
    fixture.verify();
    const wallet = fixture.flush();
    assert.equal(wallet.selected.address, expected);
    assert.deepEqual(fixture.requestKeys, [expected]);
    if (expected === "embedded") {
      fixture.flush().select("external");
      assert.equal(fixture.flush().selected.address, "external");
      assert.deepEqual(fixture.refreshCalls, []);
    }
    fixture.unmount();
  }
});

test("Development Mainnet asks for a choice when multiple verified wallets have no unique embedded wallet", () => {
  for (const embedded of [[], ["a", "b"], ["client-only"]]) {
    const fixture = harness({ mainnetReads: true });
    fixture.association.associatedWallets = ["a", "b"];
    linkedWallets(fixture, ["a", "b", "client-only"], embedded);
    fixture.verify();
    const wallet = fixture.flush();
    assert.equal(wallet.selected, null);
    assert.equal(wallet.state, "select");
    assert.deepEqual(fixture.requestKeys, []);
    wallet.select("client-only");
    assert.equal(fixture.flush().selected, null);
  }
});

test("Development Mainnet unlink keeps the other wallet unselected until explicitly chosen", () => {
  const fixture = harness({ mainnetReads: true });
  fixture.association.associatedWallets = ["a", "b"];
  linkedWallets(fixture, ["a", "b"], ["a"]);
  fixture.verify();
  assert.equal(fixture.flush().selected.address, "a");
  fixture.flush();
  linkedWallets(fixture, ["b"]);
  assert.equal(fixture.flush().selected, null);
  fixture.association.associatedWallets = ["b"];
  const wallet = fixture.flush();
  assert.equal(wallet.state, "select");
  assert.ok(!fixture.requestKeys.includes("b"));
  const reload = harness({ mainnetReads: true, storage: fixture.storage });
  reload.association.associatedWallets = ["b"];
  linkedWallets(reload, ["b"]);
  reload.verify();
  assert.equal(reload.flush().selected, null);
  wallet.select("b");
  assert.equal(fixture.flush().selected.address, "b");
});

test("Development Mainnet session changes and logout hide prior selection and scope preferences by user", () => {
  const fixture = harness({ mainnetReads: true });
  fixture.association.associatedWallets = ["a", "b"];
  linkedWallets(fixture, ["a", "b"]);
  fixture.verify();
  fixture.flush().select("b");
  assert.equal(fixture.flush().selected.address, "b");
  const count = fixture.requestKeys.length;
  fixture.session.sessionValid = false;
  assert.equal(fixture.flush().selected, null);
  fixture.user.id = "second";
  fixture.session.sessionScope = "second-session";
  fixture.session.sessionValid = true;
  assert.equal(fixture.flush().selected, null);
  assert.equal(fixture.requestKeys.length, count);
  fixture.association.sessionScope = "second-session";
  assert.equal(fixture.flush().state, "select");
});
