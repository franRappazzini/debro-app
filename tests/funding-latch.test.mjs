import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";

const source = ts.transpileModule(readFileSync(new URL("../app/broker/wallet-session.tsx", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText;

function harness() {
  const hooks = [];
  let index = 0, pending = [];
  const fundingCalls = [], refreshCalls = [];
  let exitCallback = null;
  const modal = { isOpen: false };
  const deferred = { manual: false, queue: [] };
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
      if (changed) hooks[i] = { deps, callback }; pending.push({ changed, callback }); },
  };
  const now = Date.now();
  const association = {
    sessionScope: "scope", network: "mainnet", mainnetFunding: true,
    associationVerifiedAt: now - 1000, expiresAt: Math.floor(now / 1000) + 3600,
    associatedWallets: ["owned"],
  };
  const portfolio = {
    associatedWallets: ["owned"], walletBalances: [{ address: "owned", solLamports: "1", usdcAvailableAtoms: "0" }],
    walletCount: 1, fetchedAt: now, associationVerifiedAt: association.associationVerifiedAt,
    fundsStatus: "fresh", fundsFetchedAt: now, indexedAt: now,
  };
  const compiled = { exports: {} };
  vm.runInNewContext(source, {
    exports: compiled.exports, module: compiled, Date,
    process: { env: { NODE_ENV: "production", NEXT_PUBLIC_DEBRO_CANARY: "true", NEXT_PUBLIC_PRIVY_FUNDING_PREVIEW: "true" } },
    navigator: { clipboard: { writeText: async () => {} } },
    window: { location: { hostname: "localhost" }, setInterval: () => 0, addEventListener: () => {}, removeEventListener: () => {} },
    document: { visibilityState: "visible", addEventListener: () => {}, removeEventListener: () => {} },
    require: id => {
      if (id === "next/navigation") return {};
      if (id === "react") return react;
      if (id === "react/jsx-runtime") return { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) };
      if (id === "@tanstack/react-query") return {
        useQuery: options => options.refetchInterval
          ? { data: association, isError: false, dataUpdatedAt: Date.now() }
          : { data: portfolio, isError: false, dataUpdatedAt: Date.now() },
        useQueryClient: () => ({
          fetchQuery: () => deferred.manual ? new Promise(resolve => deferred.queue.push(() => resolve(association))) : Promise.resolve(association),
          invalidateQueries: async () => {}, resetQueries: async () => {},
        }),
      };
      if (id === "@privy-io/react-auth") return { useModalStatus: () => ({ isOpen: modal.isOpen }) };
      if (id === "@privy-io/react-auth/solana") return { useFundWallet: options => {
        exitCallback = options?.onUserExited;
        return { fundWallet: async request => { fundingCalls.push(request); modal.isOpen = true; flush(); } };
      } };
      if (id.includes("funding-preview")) return { fundingPreviewRequest: () => ({ address: "owned" }), mainnetFundingOptions: { chain: "solana:mainnet" } };
      if (id.includes("funds-view")) return { selectedAddress: list => list[0]?.address ?? null, fundsFresh: () => true,
        portfolioDisplayFreshness: () => "fresh", formatAtoms: () => "0", copyAddress: async () => "copied" };
      if (id.includes("data/portfolio")) return {
        portfolioRoute: () => true, associationValidityMs: 120_000, associationOptions: { queryKey: ["association"] },
        selectedPortfolioOptions: () => ({ queryKey: ["portfolio"] }), portfolioOptions: { queryKey: ["portfolio"] },
        refreshPortfolio: async (_client, wallet) => { refreshCalls.push(wallet); },
      };
      if (id.includes("i18n")) return { getI18n: () => ({ t: key => key }) };
      if (id.includes("Button")) return { default: () => null };
      throw Error(id);
    },
  });
  let wallet;
  function flush() {
    index = 0;
    const element = compiled.exports.WalletSession({ children: null, sessionValid: true, walletLinkKey: "links",
      expiresAt: Math.floor(Date.now() / 1000) + 3600, sessionScope: "scope" });
    wallet = element.props.value;
    const run = pending; pending = [];
    for (const effect of run) if (effect.changed) effect.callback();
    return wallet;
  }
  wallet = flush();
  return { flush, modal, fundingCalls, refreshCalls, deferred,
    exit: params => exitCallback?.({ address: "owned", chain: "solana:mainnet", fundingMethod: "manual", ...params }),
    get wallet() { return wallet; } };
}
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

test("closing the funding modal without an exit event releases the launch latch", async () => {
  const h = harness();
  await h.wallet.openFunding(); await tick();
  assert.equal(h.fundingCalls.length, 1);
  h.modal.isOpen = false; h.flush();
  await h.wallet.openFunding(); await tick();
  assert.equal(h.fundingCalls.length, 2);
});

test("an already-open Privy modal that closes without an exit event releases the launch latch", async () => {
  const h = harness();
  h.modal.isOpen = true; h.flush();
  await h.wallet.openFunding(); await tick();
  assert.equal(h.fundingCalls.length, 1);
  h.modal.isOpen = false; h.flush();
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

test("a normal exit clears the latch and refreshes only the launched wallet", async () => {
  const h = harness();
  await h.wallet.openFunding(); await tick();
  h.exit();
  h.modal.isOpen = false; h.flush();
  assert.deepEqual(h.refreshCalls, ["owned"]);
  await h.wallet.openFunding(); await tick();
  assert.equal(h.fundingCalls.length, 2);
});
