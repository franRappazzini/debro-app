import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import * as react from "react";
import { jsx, jsxs, Fragment } from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import { getI18n } from "../lib/i18n/index.mts";
import * as investmentPreview from "../lib/transactions/investment-preview.mts";
import * as slippageSettings from "../lib/transactions/slippage-settings.mts";
import * as investmentReview from "../lib/transactions/investment-review.mts";
import * as canaryDiagnostics from "../lib/transactions/canary-review-diagnostics.mts";
import * as mintAmounts from "../lib/xstocks/mint-amounts.mts";
import * as settledReference from "../lib/transactions/settled-cost-reference.mts";
import { walletNetworks } from "../lib/portfolio/networks.mts";
import { resolveButtonState } from "../components/ui/state.mts";
import { abbreviated, signatureLinkModule, syntheticSignature } from "./fixtures/transaction-signature-link.mjs";

const asset = { assetId: "aaplx", mint: "AaplxMint1111111111111111111111111111111111", tokenProgram: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", decimals: 8, symbol: "AAPLx", name: "Apple xStock" };
const usdcMint = walletNetworks.mainnet.usdcMint;
const epoch = 1_796_300_000_000;

function fakeClock(start = epoch) {
  const clock = { value: start };
  let nextId = 1;
  const timers = new Map();
  const setTimeout = (fn, ms = 0) => {
    const id = nextId++;
    timers.set(id, { fn, at: clock.value + Math.max(0, Number(ms) || 0) });
    return id;
  };
  const clearTimeout = id => { timers.delete(id); };
  const advance = ms => {
    const target = clock.value + ms;
    for (;;) {
      const due = [...timers.entries()].filter(([, timer]) => timer.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      timers.delete(due[0]);
      clock.value = Math.max(clock.value, due[1].at);
      due[1].fn();
    }
    clock.value = target;
  };
  return { clock, setTimeout, clearTimeout, advance };
}

function transpile(path) {
  return ts.transpileModule(readFileSync(new URL(path, import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
}

function createHooks() {
  const instances = new Map();
  let active;
  let pendingEffects = [];
  let dirty = false;
  const schedule = () => { dirty = true; };

  function instance(key) {
    let state = instances.get(key);
    if (!state) { state = { cells: [], cursor: 0, cleanups: new Map() }; instances.set(key, state); }
    return state;
  }

  const hooks = {
    useState(initial) {
      const state = active, index = state.cursor++;
      let cell = state.cells[index];
      if (!cell) {
        cell = { value: typeof initial === "function" ? initial() : initial };
        cell.set = next => {
          const value = typeof next === "function" ? next(cell.value) : next;
          if (Object.is(value, cell.value)) return;
          cell.value = value;
          schedule();
        };
        state.cells[index] = cell;
      }
      return [cell.value, cell.set];
    },
    useRef(initial) {
      const state = active, index = state.cursor++;
      state.cells[index] ??= { current: initial };
      return state.cells[index];
    },
    useId() {
      const state = active, index = state.cursor++;
      state.cells[index] ??= `test-id-${index}`;
      return state.cells[index];
    },
    useEffect(effect, deps) {
      const state = active, index = state.cursor++;
      const cell = state.cells[index];
      const changed = !cell || deps === undefined || !cell.deps || deps.length !== cell.deps.length || deps.some((dep, i) => !Object.is(dep, cell.deps[i]));
      if (!changed) return;
      state.cells[index] = { deps };
      pendingEffects.push({ state, index, effect });
    },
    useEffectEvent(fn) {
      const state = active, index = state.cursor++;
      let cell = state.cells[index];
      if (!cell) {
        cell = { fn, stable: (...args) => cell.fn(...args) };
        state.cells[index] = cell;
      }
      cell.fn = fn;
      return cell.stable;
    },
  };

  return {
    hooks, instance,
    setActive(state) { active = state; },
    takeEffects() { const effects = pendingEffects; pendingEffects = []; return effects; },
    isDirty() { return dirty; },
    clearDirty() { dirty = false; },
    cleanup(key) {
      const state = instance(key);
      for (const cleanup of state.cleanups.values()) {
        try { cleanup(); } catch { /* cleanup failures must not mask the assertion under test */ }
      }
      state.cleanups.clear();
    },
  };
}

function createRenderer(Component, runtime) {
  const rendered = new Set();
  let rootProps;
  let tree;

  function resolve(node, path) {
    if (node === null || node === undefined || typeof node !== "object") return node;
    if (Array.isArray(node)) return node.map((child, index) => resolve(child, `${path}/${index}`));
    if (typeof node.type === "function") {
      const key = `${path}${node.key === undefined || node.key === null ? "" : `#${node.key}`}`;
      rendered.add(key);
      const state = runtime.instance(key);
      state.cursor = 0;
      runtime.setActive(state);
      const output = node.type(node.props);
      runtime.setActive(undefined);
      return resolve(output, key);
    }
    const props = node.props && typeof node.props === "object" ? { ...node.props } : node.props;
    if (props && "children" in props) props.children = resolve(props.children, path);
    return { ...node, props };
  }

  function runEffects() {
    for (const { state, index, effect } of runtime.takeEffects()) {
      const previous = state.cleanups.get(index);
      if (previous) { try { previous(); } catch { /* cleanup failures are not under test */ } state.cleanups.delete(index); }
      const cleanup = effect();
      if (typeof cleanup === "function") state.cleanups.set(index, cleanup);
    }
  }

  function flush(limit = 100) {
    for (let round = 0; round < limit; round++) {
      const before = new Set(rendered);
      rendered.clear();
      tree = resolve({ type: Component, props: rootProps }, "root");
      runtime.clearDirty();
      runEffects();
      for (const key of before) if (!rendered.has(key)) runtime.cleanup(key);
      if (!runtime.isDirty()) return tree;
    }
    throw new Error("render did not settle");
  }

  return {
    render(props) { rootProps = props; return flush(); },
    get tree() { return tree; },
    flush,
  };
}

function nodes(root) {
  const found = [];
  const walk = node => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) return node.forEach(walk);
    found.push(node);
    walk(node.props?.children);
  };
  walk(root);
  return found;
}

function allText(root) {
  const found = [];
  const walk = node => {
    if (typeof node === "string") { found.push(node); return; }
    if (Array.isArray(node)) return node.forEach(walk);
    if (node && typeof node === "object") walk(node.props?.children);
  };
  walk(root);
  return found;
}

function ticket(root) {
  return nodes(root).find(node => node.type === "ticket-probe");
}

function action(root) {
  const current = ticket(root);
  return current && (current.props.kind === "review" ? current.props.confirmation : current.props.action);
}

function actionButton(root) {
  return nodes(root).filter(node => node.type === "Button" && node.props?.fullWidth === true).at(-1);
}

function walletFixture(address, kind) {
  return { address, standardWallet: {
    chains: ["solana:mainnet"],
    accounts: [{ address, chains: ["solana:mainnet"], features: ["solana:signTransaction"] }],
    features: kind === "external"
      ? { "standard:connect": { version: "1.0.0" }, "solana:signTransaction": { version: "1.0.0" } }
      : { "solana:signTransaction": { version: "1.0.0" } },
  } };
}

function reviewBody(clock, { inputAtoms = "1800000", outputAtoms = "100000", minimumOutputAtoms = "99000" } = {}) {
  const expiresAt = clock.clock.value + 30_000;
  // Mirrors the actual managed review response: it carries the managed
  // discriminator and a commitment, but no message commitment yet (that is
  // issued by signing preparation) and no approval object.
  return {
    operationId: "operation-1", commitment: "c".repeat(64), managed: true,
    terms: { inputAtoms, outputAtoms, minimumOutputAtoms, expiresAt,
      display: { input: "1.80", output: "0.01", minimum: "0.0099", orderPrice: "180", tradingRate: "0",
        additionalFees: "0", totalSettlement: "1.80", expiresAt } },
    presentedAt: clock.clock.value, canConfirm: true, requestInputAtoms: inputAtoms,
    providerEconomics: { slippageBps: 50 }, slippageBps: 50,
  };
}

function response(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

function harness({ wallet = "wallet-a", kind = "external", clock = fakeClock(), sell, reviewResponses, signApproved, statusBody, dismissResponse, executionMode, submitResponse, currentBody, referencePriceUsd, confirmationAvailable = true } = {}) {
  const current = { wallet, kind };
  const calls = [];
  const referenceEnabled = [];
  let generatedKeys = 0;
  let buyEvidence = { cluster: "mainnet", wallet, mint: usdcMint, availableAtoms: "5000000", verifiedAt: clock.clock.value - 1, validUntil: clock.clock.value + 60_000 };
  let sellEvidence = sell ?? { cluster: "mainnet", wallet, mint: asset.mint, availableAtoms: "0", verifiedAt: clock.clock.value - 1, validUntil: clock.clock.value + 60_000 };
  let held;
  let heldResolve;
  let reviewIndex = 0;
  const responses = reviewResponses ?? [() => response(200, reviewBody(clock))];
  const fetchCalls = [];
  const fetch = async (url, options = {}) => {
    const path = String(url);
    const body = options.body ? JSON.parse(options.body) : undefined;
    fetchCalls.push({ path, body, signal: options.signal });
    if (path.startsWith("/api/trading/canary-operation")) {
      if (body?.action === "dismiss" && dismissResponse) {
        const result = await dismissResponse;
        if (result.ok && body.operationId === currentBody?.operationId) currentBody = undefined;
        return result;
      }
      if (body?.action === "current") return response(200, currentBody ?? { operationId: null });
      if (body?.action === "status") return response(200, statusBody ?? { recorded: true });
      if (body?.action === "approve") return response(200, { status: "prepared" });
      if (body?.action === "sign") return response(200, { executionMode, transaction: "unsigned", expiresAt: clock.clock.value + 60_000,
        messageCommitment: "m".repeat(64), expected: {}, lookupTables: [] });
      if (body?.action === "submit") return submitResponse ?? response(200, { executionMode, status: "pending" });
      return response(200, { recorded: true });
    }
    if (path.startsWith("/api/trading/canary-review")) {
      calls.push({ path, body: JSON.parse(options.body) });
      if (held) return held;
      const build = responses[Math.min(reviewIndex++, responses.length - 1)];
      const result = build(calls.length, calls.at(-1));
      return typeof result === "function" ? result() : result;
    }
    if (path.startsWith("/api/trading/quote")) {
      calls.push({ path, body: undefined });
      return response(200, {});
    }
    return response(200, {});
  };

  const runtime = createHooks();
  const compiled = { exports: {} };
  const queryClient = { invalidateQueries: async () => {}, fetchQuery: async () => ({}), setQueryData: () => {}, getQueryData: () => undefined };
  const ui = {
    Button: props => ({ type: "Button", props: { ...props, disabled: resolveButtonState({ disabled: props.disabled, loading: props.loading }).disabled } }),
    CompactControl: props => ({ type: "CompactControl", props }),
    CompactControlGroup: props => ({ type: "CompactControlGroup", props }),
    FinancialText: props => ({ type: "FinancialText", props }),
    Icon: props => ({ type: "Icon", props }),
    Input: props => ({ type: "Input", props }),
    KeyValueList: props => ({ type: "KeyValueList", props }),
    StateMessage: props => ({ type: "StateMessage", props }),
  };
  const ticketModule = { exports: {} };
  vm.runInNewContext(transpile("../components/ui/InvestmentTicket.tsx"), {
    module: ticketModule, exports: ticketModule.exports, Error, Object,
    require: id => {
      if (id === "react/jsx-runtime") return { jsx, jsxs, Fragment };
      if (id === "./BuySellSelector") return { __esModule: true, default: props => ({ type: "BuySellSelector", props }) };
      if (id === "./Button") return { __esModule: true, default: ui.Button };
      if (id === "./CompactControl") return { __esModule: true, default: ui.CompactControl, CompactControlGroup: ui.CompactControlGroup };
      if (id === "./FinancialText") return { __esModule: true, default: ui.FinancialText };
      if (id === "./Input") return { __esModule: true, default: ui.Input };
      if (id === "./Icon") return { __esModule: true, default: ui.Icon };
      if (id === "./KeyValueList") return { __esModule: true, default: ui.KeyValueList };
      if (id === "./Surface") return { __esModule: true, default: props => ({ type: "Surface", props }) };
      if (id === "./buy-sell.mts") return {};
      throw new Error(`unresolved ticket module: ${id}`);
    },
  });
  ui.InvestmentTicket = props => [{ type: "ticket-probe", props }, ticketModule.exports.default(props)];

  const sessionStorage = new Map(), localStorage = new Map();
  const documentListeners = new Map();
  const document = {
    hidden: false, visibilityState: "visible",
    addEventListener(type, callback) {
      const listeners = documentListeners.get(type) ?? [];
      listeners.push(callback);
      documentListeners.set(type, listeners);
    },
    removeEventListener(type, callback) {
      const listeners = documentListeners.get(type) ?? [];
      documentListeners.set(type, listeners.filter(listener => listener !== callback));
    },
    getElementById() { return null; },
  };
  vm.runInNewContext(transpile("../app/broker/investment-order.tsx"), {
    module: compiled, exports: compiled.exports, console, Error,
    process: { env: { NEXT_PUBLIC_DEBRO_CANARY: "true" } },
    fetch, crypto: { randomUUID: () => `key-${++generatedKeys}` },
    AbortController, AbortSignal, URLSearchParams, URL, btoa,
    Date: class extends Date { constructor(...args) { super(...(args.length ? args : [clock.clock.value])); } static now() { return clock.clock.value; } },
    setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout,
    document, DOMException, window: { addEventListener() {}, removeEventListener() {} },
    sessionStorage: { getItem: key => sessionStorage.get(key) ?? null, setItem: (key, value) => sessionStorage.set(key, value) },
    localStorage: { getItem: key => localStorage.get(key) ?? null, setItem: (key, value) => localStorage.set(key, value) },
    require: id => {
      if (id === "react/jsx-runtime") return { jsx, jsxs, Fragment };
      if (id === "react") return runtime.hooks;
      if (id === "@privy-io/react-auth") return { usePrivy: () => ({ user: { id: "user-1", linkedAccounts: [] }, authenticated: true }) };
      if (id === "@privy-io/react-auth/solana") return {
        useWallets: () => ({ wallets: current.disconnected ? [] : [walletFixture(current.wallet, current.kind)] }),
        useSignTransaction: () => ({ signTransaction: async () => ({}) }),
      };
      if (id === "@tanstack/react-query") return {
        useQuery: options => {
          if (options.queryKey?.[1] === "settled-cost-reference") referenceEnabled.push(options.enabled);
          return options.queryKey?.[1] === "investment-balances"
            ? { data: { assetId: asset.assetId, buy: buyEvidence, sell: sellEvidence, planningAvailable: true, confirmationAvailable }, isError: false, isFetching: false, refetch: async () => {} }
            : { data: undefined, isError: false, isFetching: false };
        },
        useQueryClient: () => queryClient,
      };
      if (id === "./wallet-session") return { useWalletSession: () => ({ selected: { address: current.wallet } }) };
      if (id === "@/lib/transactions/intent.mts") return { canaryWalletSigningTimeoutMs: 45_000 };
      if (id === "@/lib/data/queries.mts") return { privateJson: async () => ({}) };
      if (id === "@/lib/data/investment-history.mts") return { investmentHistoryKey: address => ["private", "investment-history", address] };
      if (id === "@/lib/data/portfolio.mts") return { applySettlementToCache: () => false, refreshAfterSettlement: async () => {} };
      if (id === "@/lib/portfolio/settlement.mts") return { settlementPosition: () => undefined };
      if (id === "./investment-completion") return { __esModule: true, default: () => null };
      if (id === "./transaction-signature-link") return signatureLinkModule;
      if (id === "@/lib/transactions/investment-completion.mts") return { claimCompletion: () => false, completesActiveInvestment: () => false, completionKey: () => "completion" };
      if (id === "@/lib/transactions/privy-signing.mts") return { PrivySigningFailure: class extends Error {}, privySigningWallet: () => ({}),
        signApprovedPrivyTransaction: signApproved ?? (async () => new Uint8Array()) };
      if (id === "@/lib/i18n/index.mts") return { getI18n };
      if (id === "@/lib/transactions/investment-preview.mts") return { ...investmentPreview,
        createInvestmentQuoteReader: (...args) => investmentPreview.createInvestmentQuoteReader(fetch, ...args) };
      if (id === "@/lib/transactions/slippage-settings.mts") return slippageSettings;
      if (id === "@/lib/transactions/investment-review.mts") return investmentReview;
      if (id === "@/lib/transactions/canary-review-diagnostics.mts") return canaryDiagnostics;
      if (id === "@/lib/xstocks/mint-amounts.mts") return mintAmounts;
      if (id === "@/components/ui") return ui;
      if (id === "next/link") return { __esModule: true, default: props => ({ type: "Link", props }) };
      throw new Error(`unresolved order module: ${id}`);
    },
  });

  const renderer = createRenderer(compiled.exports.default, runtime);
  const settle = async (rounds = 40) => {
    for (let i = 0; i < rounds; i++) {
      clock.advance(0);
      await Promise.resolve();
      renderer.flush();
    }
    return renderer.tree;
  };
  return {
    clock, calls, fetchCalls, referenceEnabled,
    render: () => renderer.render({ asset, logo: null, referencePriceUsd, referenceCostProvider: "coingecko" }),
    settle,
    ticket: () => ticket(renderer.tree),
    tree: () => renderer.tree,
    action: () => action(renderer.tree),
    disconnect() { current.disconnected = true; },
    switchWallet(address, nextKind = current.kind) {
      current.wallet = address; current.kind = nextKind;
      buyEvidence = { ...buyEvidence, wallet: address };
      sellEvidence = { ...sellEvidence, wallet: address };
    },
    setSell(evidence) { sellEvidence = evidence; },
    holdReview() {
      held = new Promise(resolve => { heldResolve = resolve; });
      return held;
    },
    resolveReview(body) { held = undefined; heldResolve?.(body); heldResolve = undefined; },
    setHidden(hidden) {
      document.hidden = hidden;
      document.visibilityState = hidden ? "hidden" : "visible";
      const listeners = documentListeners.get("visibilitychange") ?? [];
      for (const listener of listeners) listener();
      return listeners.length > 0;
    },
  };
}

test("editing a Mainnet amount does not request Jupiter and Review sends one executable order", async () => {
  for (const kind of ["external", "embedded"]) {
    const h = harness({ kind, referencePriceUsd: "351.27" });
    h.render();
    await h.settle();
    const field = h.ticket().props.field;
    field.change("1.80");
    // Past the 500ms edit debounce: an automatic indicative quote would fire here.
    h.clock.advance(600);
    await h.settle();
    assert.deepEqual(h.calls, [], `${kind}: editing must not request a quote or review`);
    assert.deepEqual(Array.from(h.ticket().props.rows, row => row.label), ["Estimated price per share", "Estimated shares", "Order type"]);
    assert.ok(allText(h.ticket().props.rows[0].value).includes("≈ 351.27 USD"));
    assert.doesNotMatch(allText(h.tree()).join(" "), /CoinGecko reference only/u);
    const review = h.action();
    assert.equal(review.disabled, false, `${kind}: a valid amount with verified funds enables Review`);
    review.run();
    await h.settle();
    assert.equal(h.calls.length, 1, `${kind}: one explicit Review sends exactly one order`);
    assert.deepEqual(h.calls[0].body, {
      assetId: "aaplx", wallet: "wallet-a", direction: "buy", inputAtoms: "1800000", key: "key-1",
    }, `${kind}: the order uses the selected associated wallet and exact atoms`);
    await h.settle();
    assert.equal(h.ticket().props.kind, "review", `${kind}: the provider terms render for confirmation`);
    assert.equal(h.calls.length, 1, `${kind}: rendering the review does not repeat the order`);
    assert.equal(h.fetchCalls.some(call => call.path.startsWith("/api/trading/quote")), false);
    assert.ok(h.referenceEnabled.length > 0 && h.referenceEnabled.every(value => value === false));
  }
});

test("candidate completion keeps exact settled amounts and renders only current indicative equivalents", () => {
  const compiled = { exports: {} };
  const content = ({ children }) => children;
  vm.runInNewContext(transpile("../app/broker/investment-completion.tsx"), {
    module: compiled, exports: compiled.exports, Error,
    Date: class extends Date { static now() { return epoch; } },
    require: id => {
      if (id === "react/jsx-runtime") return { jsx, jsxs, Fragment };
      if (id === "react") return react;
      if (id === "next/navigation") return { useRouter: () => ({ push() {} }) };
      if (id === "@/lib/i18n/index.mts") return { getI18n };
      if (id === "@/lib/transactions/settled-cost-reference.mts") return settledReference;
      if (id === "./transaction-signature-link") return signatureLinkModule;
      if (id === "@/components/ui") return {
        Button: content, FinancialText: content, Disclosure: content,
        Icon: () => null, IconButton: () => null,
        KeyValueList: ({ items }) => items.map(({ label, value }) => jsxs("p", { children: [label, " ", value] }, label)),
      };
      throw new Error(`unresolved completion module: ${id}`);
    },
  });
  const settlement = Object.freeze({ direction: "sell", input: "0.00875023", output: "1.000001", nativeCosts: "0.001", additional: "2" });
  const live = {
    provider: "jupiter-price-v3",
    sol: { usdPrice: "150", observedAt: epoch - 1000, validUntil: epoch + 1000 },
    usdc: { usdPrice: "0.75", observedAt: epoch - 1000, validUntil: epoch + 1000 },
  };
  const render = (reference, referenceCostProvider = "jupiter-price-v3", receipt = settlement, referenceUpdatedAt = epoch) =>
    renderToStaticMarkup(jsx(compiled.exports.default, { settlement: receipt, referenceCostProvider, reference, referenceUpdatedAt, symbol: "AAPLx" }));
  const fresh = render(live);
  assert.match(fresh, /Additional costs \(indicative\).*≈ 0\.15 USD/);
  assert.match(fresh, /≈ 0\.20 USDC/);
  assert.match(fresh, /0\.001 SOL/);
  const fallback = render({ ...live, sol: { ...live.sol, validUntil: epoch } });
  assert.match(fallback, /Additional costs.*0\.001 SOL/);
  const expiredOnArrival = render(live, "jupiter-price-v3", settlement, epoch + 1000);
  assert.match(expiredOnArrival, /Additional costs.*0\.001 SOL/);
  assert.doesNotMatch(expiredOnArrival, /≈/);
  assert.match(fallback, /Indicative USD estimate unavailable/);
  assert.doesNotMatch(fallback, /≈|2\.00 USDC/);
  assert.match(fallback, /Received 1\.000001 USDC/);
  assert.match(fresh, /Received 1\.000001 USDC/);
  const coinGecko = { solUsd: 150, usdcUsd: 0.75 };
  for (const reference of [undefined, "invalid", { ...live, sol: null }, coinGecko]) {
    const nativeOnly = render(reference, "jupiter-price-v3", { ...settlement, nativeCosts: "0.000000001" });
    assert.match(nativeOnly, /Additional costs.*0\.000000001 SOL/);
    assert.doesNotMatch(nativeOnly, /≈|2\.00 USDC/);
  }
  assert.match(render(coinGecko, "coingecko"), /Additional costs.*≈ 0\.20 USDC/);
  assert.match(render(live, "coingecko"), /Additional costs.*≈ 2\.00 USDC/);
  assert.match(render(undefined, "coingecko"), /Additional costs.*≈ 2\.00 USDC/);
});

test("an indicative edit without confirmation capability keeps its reference-only notice", async () => {
  const h = harness({ referencePriceUsd: "351.27", confirmationAvailable: false });
  h.render();
  await h.settle();
  h.ticket().props.field.change("1.80");
  await h.settle();
  assert.equal(h.action().disabled, true);
  assert.match(allText(h.tree()).join(" "), /CoinGecko reference only/u);
  assert.deepEqual(h.calls, []);
});

test("external and embedded wallet flows sign and submit the committed Jupiter order without an approval round trip", async () => {
  for (const kind of ["external", "embedded"]) {
    const h = harness({ kind });
    h.render();
    await h.settle();
    h.ticket().props.field.change("1.80");
    await h.settle();
    h.action().run();
    await h.settle();
    assert.equal(h.ticket().props.kind, "review", `${kind}: Jupiter order is ready for consent`);
    h.action().run();
    await h.settle();
    const calls = h.fetchCalls.filter(call => call.body?.action);
    const sign = calls.find(call => call.body.action === "sign");
    const submit = calls.find(call => call.body.action === "submit");
    assert.ok(sign, `${kind}: wallet signing starts after consent`);
    assert.ok(submit, `${kind}: signed order is submitted immediately`);
    assert.equal(calls.some(call => call.body.action === "approve"), false, `${kind}: no redundant approval request`);
    assert.equal(sign.body.commitment, "c".repeat(64));
    assert.equal(submit.body.commitment, sign.body.commitment);
    assert.equal(typeof submit.body.signedTransaction, "string");
  }
});

test("a late wallet mismatch comparison uses the rejected signing trace without submitting", async () => {
  let report;
  const h = harness({
    statusBody: { status: "prepared", providerStatus: "approved", canResumeSigning: true },
    signApproved: async ({ onStage, onMismatch }) => {
      report = onMismatch;
      onStage("signature", { responseKind: "transaction", byteLength: 653 });
      throw new Error("changed-transaction-message");
    },
  });
  h.render();
  await h.settle();
  h.ticket().props.field.change("1.80");
  await h.settle();
  h.action().run();
  await h.settle();
  h.action().run();
  await h.settle();
  assert.equal(h.ticket().props.title, "Order not submitted");
  assert.match(h.ticket().props.description, /wallet changed the transaction/i);
  h.clock.advance(1_000);
  await h.settle();
  assert.equal(h.ticket().props.title, "Order not submitted");
  assert.doesNotMatch(allText(h.tree()).join(" "), /Resume investment|verify the result|changed-transaction-message/);
  const failure = h.fetchCalls.find(call => call.body?.stage === "signature-verification-failed");
  assert.equal(failure.body.reason, "modified-message-bytes");
  report({ messageEqual: false });
  const event = h.fetchCalls.find(call => call.body?.stage === "message-comparison");
  assert.equal(event.body.action, "signing-diagnostic");
  assert.equal(event.body.traceId, failure.body.traceId);
  assert.equal(event.body.operationId, failure.body.operationId);
  assert.equal(event.body.comparison.messageEqual, false);
  assert.equal(actionButton(h.tree()).props.children, "Back to order");
  actionButton(h.tree()).props.onClick();
  await h.settle();
  assert.equal(h.ticket().props.kind, "edit");
  assert.equal(h.fetchCalls.find(call => call.body?.action === "dismiss").body.operationId, failure.body.operationId);
  assert.equal(h.calls.length, 1, "dismissing never creates an order");
  h.action().run();
  await h.settle();
  assert.equal(h.calls.length, 2);
  assert.notEqual(h.calls[0].body.key, h.calls[1].body.key);
  assert.equal(h.ticket().props.kind, "review");
  assert.equal(h.fetchCalls.filter(call => call.body?.action === "sign").length, 1);
  assert.equal(h.fetchCalls.some(call => call.body?.action === "submit"), false);
});

test("a failed dismissal keeps tracking a concurrent submission after a local mismatch", async () => {
  const h = harness({
    signApproved: async () => { throw new Error("changed-transaction-message"); },
    dismissResponse: response(409, {}),
    statusBody: { status: "pending", uncertain: true, stage: "investment-pending", submittedAt: epoch },
  });
  h.render();
  await h.settle();
  h.ticket().props.field.change("1.80");
  await h.settle();
  h.action().run();
  await h.settle();
  h.action().run();
  await h.settle();
  assert.equal(h.ticket().props.title, "Order not submitted");
  await actionButton(h.tree()).props.onClick();
  await h.settle();
  assert.ok(allText(h.tree()).includes(getI18n().t("investment.dismissFailed")));
  h.clock.advance(1_000);
  await h.settle();
  assert.equal(h.ticket().props.state, "processing");
  assert.equal(h.calls.length, 1);
  assert.equal(h.fetchCalls.some(call => call.body?.action === "submit"), false);
});

test("polling keeps the managed operation's commitment, provider status, result and message", async () => {
  const messageCommitment = "m".repeat(64);
  const signature = syntheticSignature(154);
  const h = harness({ statusBody: { operationId: "operation-1", status: "finalized", stage: "investment-finalized",
    commitment: "c".repeat(64), messageCommitment, providerStatus: "succeeded",
    providerMessage: "Settled by the provider", providerResult: { signature, outputAtoms: "100000" },
    summary: { direction: "buy", input: "1.8", output: "0.01" } } });
  h.render();
  await h.settle();
  h.ticket().props.field.change("1.80");
  await h.settle();
  h.action().run();
  await h.settle();
  h.action().run();
  await h.settle();
  h.clock.advance(1_000);
  await h.settle();
  assert.equal(h.ticket().props.kind, "status");
  assert.equal(h.ticket().props.title, getI18n().t("investment.successTitle"));
  assert.equal(h.ticket().props.description, "Settled by the provider");
  assert.ok(allText(h.tree()).includes(abbreviated(signature)), "the provider result survives polling");
  assert.ok(!allText(h.tree()).includes(signature));
  assert.ok(nodes(h.tree()).some(node => node.props.href === `https://explorer.solana.com/tx/${signature}`));
});

test("a pending Review is disabled and cannot dispatch twice; a rate-limited retry keeps the intent key", async () => {
  const h = harness({ reviewResponses: [() => response(429, { recovery: { retryAfterMs: 5_000 } }), () => response(200, reviewBody(h.clock))] });
  h.render();
  await h.settle();
  h.ticket().props.field.change("1.80");
  await h.settle();
  const pending = h.holdReview();
  h.action().run();
  await h.settle();
  assert.equal(h.action().loading, true);
  assert.equal(actionButton(h.tree()).props.disabled, true, "the rendered ticket button is disabled while pending");
  await h.settle();
  assert.equal(h.calls.length, 1, "a pending Review cannot dispatch a second order");
  h.resolveReview(response(429, { recovery: { retryAfterMs: 5_000 } }));
  await pending;
  await h.settle();
  assert.equal(h.calls.length, 1);
  assert.equal(h.action().disabled, true, "the cooldown disables another click");
  assert.match(h.action().label, /retry/i);
  h.clock.advance(5_000);
  await h.settle();
  assert.equal(h.action().disabled, false, "the real retry deadline re-enables Review");
  h.action().run();
  await h.settle();
  assert.equal(h.calls.length, 2);
  assert.equal(h.calls[1].body.key, h.calls[0].body.key, "a safe retry of the same intent reuses its idempotency key");
  assert.equal(h.calls[1].body.inputAtoms, "1800000");
});

test("switching the selected wallet cancels the pending review and never publishes its result", async () => {
  const h = harness();
  h.render();
  await h.settle();
  h.ticket().props.field.change("1.80");
  await h.settle();
  const pending = h.holdReview();
  h.action().run();
  await h.settle();
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].body.wallet, "wallet-a");
  h.switchWallet("wallet-b", "embedded");
  await h.settle();
  assert.equal(h.ticket().props.kind, "edit", "the other wallet does not inherit the pending review");
  assert.equal(h.fetchCalls.find(call => call.path.startsWith("/api/trading/canary-review")).signal.aborted, true,
    "unmounting the previous ticket cancels its request");
  h.resolveReview(response(200, reviewBody(h.clock)));
  await pending;
  await h.settle();
  assert.equal(h.ticket().props.kind, "edit", "a late response from the previous wallet is discarded");
  h.ticket().props.field.change("1.00");
  await h.settle();
  h.action().run();
  await h.settle();
  assert.equal(h.calls.length, 2);
  assert.equal(h.calls[1].body.wallet, "wallet-b");
  assert.notEqual(h.calls[1].body.key, h.calls[0].body.key);
});

test("mobile visibility changes do not abort signing and a resolved wallet response submits once", async () => {
  let resolveWallet;
  let signingStarted = 0;
  const h = harness({ signApproved: async ({ onStage }) => {
    signingStarted++;
    onStage("requesting");
    return new Promise(resolve => { resolveWallet = value => {
      onStage("signature", { responseKind: "transaction", byteLength: 100 });
      resolve(value);
    }; });
  } });
  h.render();
  await h.settle();
  h.ticket().props.field.change("1.80");
  await h.settle();
  h.action().run();
  await h.settle();
  h.action().run();
  await h.settle();
  const signRequest = h.fetchCalls.find(call => call.body?.action === "sign");
  assert.ok(signRequest);
  assert.equal(signingStarted, 1, JSON.stringify(h.fetchCalls.map(call => call.body?.stage ?? call.body?.action)));
  assert.equal(h.setHidden(true), true);
  await h.settle();
  assert.equal(signRequest.signal.aborted, false, "backgrounding the mobile browser must not cancel the wallet prompt");
  assert.equal(h.fetchCalls.some(call => call.body?.action === "submit"), false);
  resolveWallet(new Uint8Array([1, 2, 3]));
  await h.settle();
  assert.equal(h.fetchCalls.filter(call => call.body?.action === "submit").length, 1);
  assert.ok(h.fetchCalls.some(call => call.body?.stage === "signing-page-hidden"),
    JSON.stringify(h.fetchCalls.map(call => call.body)));
  assert.ok(h.fetchCalls.some(call => call.body?.stage === "wallet-response-received" && call.body?.responseKind === "transaction"));
});

test("wallet/session unmount aborts a pending signature and never dispatches it", async () => {
  let resolveWallet;
  let signingStarted = 0;
  const h = harness({ signApproved: async ({ onStage }) => {
    signingStarted++;
    onStage("requesting");
    return new Promise(resolve => { resolveWallet = value => {
      onStage("signature", { responseKind: "transaction", byteLength: 100 });
      resolve(value);
    }; });
  } });
  h.render();
  await h.settle();
  h.ticket().props.field.change("1.80");
  await h.settle();
  h.action().run();
  await h.settle();
  h.action().run();
  await h.settle();
  const signRequest = h.fetchCalls.find(call => call.body?.action === "sign");
  assert.ok(signRequest);
  assert.equal(signingStarted, 1, JSON.stringify(h.fetchCalls.map(call => call.body?.stage ?? call.body?.action)));
  h.switchWallet("wallet-b", "embedded");
  await h.settle();
  assert.equal(signRequest.signal.aborted, true);
  resolveWallet(new Uint8Array([1, 2, 3]));
  await h.settle();
  assert.equal(h.fetchCalls.some(call => call.body?.action === "submit"), false);
  assert.ok(h.fetchCalls.some(call => call.body?.stage === "signing-cancelled" && call.body?.reason === "unmounted"));
});

test("a changed scaled multiplier refuses a sell retry instead of reusing stale raw atoms", async () => {
  const clock = fakeClock();
  const mintEvidence = { cluster: "mainnet", mint: asset.mint, tokenProgram: asset.tokenProgram, decimals: asset.decimals,
    multiplier: 2, scaled: true, validUntil: clock.clock.value + 60_000,
    clock: { unixTimestamp: BigInt(clock.clock.value / 1000), slot: BigInt(1), observedAt: clock.clock.value, validUntil: clock.clock.value + 60_000 } };
  const sell = { cluster: "mainnet", wallet: "wallet-a", mint: asset.mint, availableAtoms: "100000000", verifiedAt: clock.clock.value - 1,
    validUntil: clock.clock.value + 60_000, mintEvidence };
  const h = harness({ clock, sell, referencePriceUsd: "351.27", reviewResponses: [() => response(429, { recovery: { retryAfterMs: 1_000 } })] });
  h.render();
  await h.settle();
  h.ticket().props.changeSide("sell");
  await h.settle();
  h.ticket().props.field.change("0.5");
  await h.settle();
  assert.deepEqual(Array.from(h.ticket().props.rows, row => row.label), ["Estimated price per share", "Estimated proceeds", "Order type"]);
  assert.doesNotMatch(allText(h.tree()).join(" "), /CoinGecko reference only/u);
  assert.deepEqual(h.calls, []);
  h.action().run();
  await h.settle();
  assert.equal(h.calls.length, 1);
  const firstAtoms = h.calls[0].body.inputAtoms;
  assert.ok(firstAtoms && firstAtoms !== "0");
  h.setSell({ ...sell, mintEvidence: { ...mintEvidence, multiplier: 1 } });
  h.clock.advance(1_000);
  await h.settle();
  h.action().run();
  await h.settle();
  assert.equal(h.calls.length, 1, "the changed multiplier must not dispatch the frozen raw amount");
  assert.equal(h.ticket().props.field.error ?? h.ticket().props.status.props.children[0].props.children,
    getI18n().t("investment.expired"));
});

function externalTicket(options = {}, sale = false) {
  const clock = fakeClock();
  const validUntil = epoch + 60_000;
  const sell = { cluster: "mainnet", wallet: "wallet-a", mint: asset.mint, availableAtoms: "100000000",
    verifiedAt: epoch - 1, validUntil, mintEvidence: {
      cluster: "mainnet", mint: asset.mint, tokenProgram: asset.tokenProgram, decimals: asset.decimals,
      multiplier: 2, scaled: true, validUntil,
      clock: { unixTimestamp: BigInt(epoch / 1000), slot: BigInt(1), observedAt: epoch, validUntil },
    } };
  const reviewed = reviewBody(clock);
  reviewed.terms.expiresAt = Number.MAX_SAFE_INTEGER;
  if (sale) {
    reviewed.requestInputAtoms = "25000000";
    reviewed.terms = { inputAtoms: "25000000", outputAtoms: "90000000", minimumOutputAtoms: "89550000",
      expiresAt: Number.MAX_SAFE_INTEGER, display: { input: "0.5", output: "90", minimum: "89.55", orderPrice: "180" } };
  }
  reviewed.providerEconomics = { executionMode: "build", networkFeeLamports: "5001", rentFeeLamports: "2039280" };
  return harness({ clock, sell, executionMode: "build", reviewResponses: [() => response(200, reviewed)], ...options });
}

async function openExternalReview(h, sale = false) {
  h.render();
  await h.settle();
  if (sale) {
    h.ticket().props.changeSide("sell");
    await h.settle();
  }
  h.ticket().props.field.change(sale ? "0.5" : "1.8");
  await h.settle();
  h.action().run();
  await h.settle();
  assert.equal(h.calls.length, 1);
}

test("build review renders an exact floor, network and rent in SOL, preserves returned bytes and polls actual settlement", async () => {
  for (const sale of [false, true]) {
    const h = externalTicket({
      signApproved: async input => {
        assert.equal(input.executionMode, "build");
        return Uint8Array.of(1, 2, 3, 4);
      },
      statusBody: { status: "finalized", executionMode: "build", providerStatus: "succeeded", stage: "investment-finalized",
        settlement: { nativeCosts: "0.002044281" },
        summary: sale ? { direction: "sell", input: "0.5", output: "90.03" } : { direction: "buy", input: "1.8", output: "0.0101" } },
    }, sale);
    await openExternalReview(h, sale);
    assert.equal(h.calls[0].body.inputAtoms, sale ? "25000000" : "1800000");
    assert.equal(h.ticket().props.kind, "review");
    const rows = nodes(h.tree()).filter(node => node.type === "KeyValueList").flatMap(node => node.props.items);
    const value = label => rows.find(row => row.label === label)?.value.props.children;
    assert.equal(value(sale ? "Minimum proceeds" : "Minimum shares"), sale ? "89.55 USDC" : "0.0099 AAPLx");
    assert.equal(value("Required from your wallet"), "0.002044281 SOL");
    assert.equal(value("Network and priority fees"), "0.000005001 SOL");
    assert.equal(value("Token account rent"), "0.00203928 SOL");
    assert.doesNotMatch(allText(h.tree()).join(" "), /Fees not yet confirmed|Price valid for/);
    h.action().run();
    await h.settle();
    assert.equal(h.fetchCalls.find(call => call.body?.action === "submit").body.signedTransaction, "AQIDBA==");
    assert.equal(h.ticket().props.state, "processing");
    h.clock.advance(1000);
    await h.settle();
    assert.equal(h.ticket().props.description, "Your order was finalized on Solana.");
    assert.equal(h.ticket().props.rows[1].label, "Received");
    assert.equal(h.ticket().props.rows[2].value.props.children, "0.002044281 SOL");
    assert.equal(h.ticket().props.rows[1].value.props.children, sale ? "90.03 USDC" : "0.0101 AAPLx");
    assert.equal(h.calls.length, 1);
  }
});

test("external insufficient SOL and rejected assertions keep a fresh review explicit", async () => {
  const insufficient = "Add SOL to cover the network fee and account rent.";
  const blocked = externalTicket({ reviewResponses: [() => response(422, { message: insufficient })] });
  await openExternalReview(blocked);
  assert.ok(allText(blocked.tree()).includes(insufficient));
  assert.equal(blocked.fetchCalls.some(call => call.body?.action === "sign"), false);

  const message = "Wallet changes could not be verified. Review again.";
  const h = externalTicket({ submitResponse: response(422, { reason: "invalid-response", message }),
    statusBody: { status: "expired", executionMode: "build", providerStatus: "unavailable", providerMessage: message } });
  await openExternalReview(h);
  h.action().run();
  await h.settle();
  assert.equal(h.ticket().props.title, "Order not submitted");
  assert.equal(h.ticket().props.description, message);
  actionButton(h.tree()).props.onClick();
  await h.settle();
  assert.equal(h.ticket().props.kind, "edit");
  assert.equal(h.calls.length, 1);
});

test("a resumed external approval cannot be dismissed over a concurrent dispatch", async () => {
  const h = externalTicket({ currentBody: { operationId: "operation-1", status: "prepared", executionMode: "build",
    providerStatus: "approved", canResumeSigning: true, commitment: "c".repeat(64) },
    dismissResponse: response(409, {}), statusBody: { status: "pending", executionMode: "build", providerStatus: "pending",
      stage: "investment-pending", uncertain: true, submittedAt: epoch } });
  h.render();
  await h.settle();
  assert.ok(allText(h.tree()).includes(getI18n().t("investment.resume")));
  actionButton(h.tree()).props.onClick();
  await h.settle();
  assert.ok(allText(h.tree()).includes(getI18n().t("investment.dismissFailed")));
  h.clock.advance(1000);
  await h.settle();
  assert.equal(h.ticket().props.state, "processing");
  assert.equal(h.calls.length, 0);
});

const olderApproval = { operationId: "older", status: "prepared", executionMode: "build",
  providerStatus: "approved", canResumeSigning: true, commitment: "c".repeat(64) };

test("dismissing a recovered approval allows a fresh build to confirm exactly once", async () => {
  const h = externalTicket({ currentBody: olderApproval, dismissResponse: response(200, { status: "expired" }) });
  h.render();
  await h.settle();
  actionButton(h.tree()).props.onClick();
  await h.settle();
  await openExternalReview(h);
  assert.equal(h.action().disabled, false);
  h.action().run();
  h.action().run();
  await h.settle();
  assert.deepEqual(h.fetchCalls.filter(c => c.body?.action === "sign").map(c => c.body.operationId), ["operation-1"]);
  assert.equal(h.fetchCalls.filter(c => c.body?.action === "submit").length, 1);
});

test("a late dismissal response cannot clear a concurrently observed submission", async () => {
  const { promise, resolve } = Promise.withResolvers();
  const h = externalTicket({ currentBody: olderApproval, dismissResponse: promise,
    statusBody: { status: "pending", uncertain: true, providerStatus: "pending", submittedAt: epoch } });
  h.render();
  await h.settle();
  actionButton(h.tree()).props.onClick();
  h.clock.advance(1000);
  await h.settle();
  resolve(response(200, { status: "expired" }));
  await h.settle();
  assert.equal(h.ticket().props.state, "processing");
  h.clock.advance(2000);
  await h.settle();
  assert.ok(h.fetchCalls.filter(c => c.body?.action === "status").length >= 2);
});

test("an unavailable selected wallet explains disabled confirmation and blocks the handler", async () => {
  const h = externalTicket();
  await openExternalReview(h);
  h.disconnect();
  h.render();
  await h.settle();
  assert.equal(h.action().disabled, true);
  assert.ok(allText(h.tree()).includes(getI18n().t("investment.connectToConfirm")));
  h.action().run();
  await h.settle();
  assert.equal(h.fetchCalls.some(c => c.body?.action === "sign"), false);
});

test("an expired review explains the block and refuses even a previously enabled handler", async () => {
  const h = harness();
  await openExternalReview(h);
  const confirm = h.action();
  assert.equal(confirm.disabled, false);
  h.clock.advance(31_000);
  confirm.run();
  await h.settle();
  assert.equal(h.action().disabled, true);
  assert.ok(nodes(h.tree()).some(n => n.type === "StateMessage" && n.props.title === getI18n().t("investment.expired")));
  assert.equal(h.fetchCalls.some(c => c.body?.action === "sign"), false);
});
