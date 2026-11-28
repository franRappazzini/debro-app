import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import vm from "node:vm";
import ts from "typescript";
import { jsx, jsxs, Fragment } from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import * as config from "../lib/debro-direct/config.mts";
import { getI18n } from "../lib/i18n/index.mts";
import * as brokerOrder from "../lib/debro-direct/broker-order.mts";
import * as intent from "../lib/debro-direct/trading-intent.mts";
import * as units from "../lib/debro-direct/trading-units.mts";
import * as view from "../lib/debro-direct/view.mts";
import { base64ToBytes } from "../lib/debro-direct/wire.mts";
import { fixtureMaker as address } from "./fixtures/debro-direct.mts";

const wallet = { address, source: "Fixture", chains: ["solana:devnet"] };
const trade = {
  id: "fixture", status: "prepared", signature: null,
  review: { wallet: address, maker: address, intent: { operation: "create", side: "bid", price: "100000", lots: "1" },
    baseAtoms: "10000", quoteAtoms: "100000", order: null, refundAtoms: null, refundMint: null,
    setupAccounts: 0, makerState: null, fee: "5000", rent: "20", sol: "100000" },
};
const signed = { status: "verified", signed: Uint8Array.of(1) };
const grant = { active: true, unsigned: "AQ==", result: { ...trade, status: "signing" } };
const pending = { active: true, result: { ...trade, status: "pending", signature: "fixtureTx" } };
const responds = data => ({ ok: true, json: async () => data });

const compiledCode = ts.transpileModule(
  readFileSync(new URL("../app/debro-direct/direct-trading-panel.tsx", import.meta.url), "utf8"),
  { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
).outputText;

/** Render the real component with controlled hooks and a scripted HTTP boundary. */
async function loadPanel({ sign, active = true, authorize = async () => grant,
  reviewTrade = trade, orders = [], fakeTimers = null, prepareReply = undefined, onStatus, onSubmit }) {
  let index = 0;
  const state = [];
  let effects = [];
  let activeEffects = [];
  const controls = [];
  const inputs = [];
  const forms = [];
  const calls = [];
  const timerQueue = [];
  const schedule = (fn, ms) => {
    const entry = { fn, ms, fired: false, cancelled: false };
    (fakeTimers ?? timerQueue).push(entry);
    return entry;
  };
  const cancel = (entry) => { if (entry && typeof entry === "object") entry.cancelled = true; };
  const react = {
    useState(initial) {
      const i = index++;
      if (!(i in state)) state[i] = initial;
      return [state[i], value => { state[i] = typeof value === "function" ? value(state[i]) : value; }];
    },
    useRef(initial) {
      const i = index++;
      state[i] ??= { current: initial };
      return state[i];
    },
    useCallback(fn) { return fn; },
    useEffect(fn) { effects.push({ fn }); },
    useLayoutEffect(fn) { effects.push({ fn }); },
  };
  const record = inner => (tag, props, key) => {
    if (tag === "button") controls.push(props);
    if (tag === "input") inputs.push(props);
    if (tag === "form") forms.push(props);
    return inner(tag, props, key);
  };
  const compiled = { exports: {} };
  const sandbox = {
    exports: compiled.exports, module: compiled, Error, AbortController, AbortSignal, btoa,
    setTimeout: fakeTimers ? schedule : setTimeout, clearTimeout: fakeTimers ? cancel : clearTimeout,
    requestAnimationFrame: fn => fn(),
    fetch: async (url, options) => {
      if (url.includes("/snapshot")) return responds({ walletAddress: address, tokens: [], orders,
        market: { baseLotSize: "10000", priceTick: "100", baseDecimals: 6, quoteDecimals: 6 } });
      const payload = JSON.parse(options.body);
      const { action, wallet } = payload;
      assert.equal(wallet, address);
      assert.equal(options.headers.Authorization, "Bearer fixture-token");
      calls.push(action);
      if (action === "status") return onStatus?.(payload) ?? responds({ active, result: reviewTrade });
      if (action === "prepare") {
        if (!prepareReply) throw new Error("Unexpected prepare request");
        return prepareReply(payload.intent, payload);
      }
      if (action === "history") return responds({ active, history: [] });
      if (action === "discard") return responds({ active, result: { ...trade, status: "failed" } });
      if (action === "authorize") return responds(await authorize());
      if (action === "submit") return onSubmit?.(payload) ?? responds(pending);
      throw new Error("Unexpected request");
    },
    require(name) {
      if (name === "react") return react;
      if (name === "react/jsx-runtime") return { jsx: record(jsx), jsxs: record(jsxs), Fragment };
      if (name === "./transaction-progress") {
        return { default: ({ phase, message, error, step, onDismiss }) => jsxs("section", {
          className: `direct-progress-${phase}`, children: [step, message ?? error ?? phase,
            onDismiss && record(jsx)("button", { onClick: onDismiss, children: "Dismiss" })],
        }) };
      }
      if (name === "./demo-market-layout") {
        return { default: ({ ticket, book }) => jsxs(Fragment, { children: [ticket, book] }) };
      }
      if (name === "./demo-onboarding") return { default: () => null };
      if (name === "./trading-activity") {
        return { default: ({ open, notice }) => jsxs(Fragment, { children: [notice, open] }) };
      }
      if (name === "./trade-review-dialog") {
        return { default: ({ title, confirmation, onCancel, onConfirm, children }) => jsxs("dialog", {
          open: true, children: [title, children, record(jsx)("button", { onClick: onCancel, children: "Cancel" }),
            onConfirm && record(jsx)("button", { onClick: onConfirm, children: confirmation })],
        }) };
      }
      if (name.includes("trading-units")) return units;
      if (name.includes("broker-order")) return brokerOrder;
      if (name === "next/link") return { default: ({ children, ...props }) => jsx("a", { ...props, children }) };
      if (name === "@privy-io/react-auth") return { usePrivy: () => ({ getAccessToken: async () => "fixture-token" }) };
      if (name.includes("i18n")) return { getI18n };
      if (name.includes("trading-intent")) return intent;
      if (name.includes("/config")) return config;
      if (name.includes("/view")) return view;
      if (name.includes("/wire")) return { base64ToBytes };
      if (name === "@/lib/data/demo-assets.mts") return { announceDemoAssetsChanged() {} };
      throw new Error("Unexpected import " + name);
    },
  };
  vm.runInNewContext(compiledCode, sandbox);
  function render() {
    index = 0;
    effects = [];
    controls.length = 0;
    inputs.length = 0;
    forms.length = 0;
    return renderToStaticMarkup(jsx(compiled.exports.DirectTradingPanel, { wallet, sign, initial: null, walletStatus: () => null }));
  }
  const setup = () => {
    activeEffects = effects;
    activeEffects.forEach(effect => { effect.cleanup = effect.fn(); });
  };
  const cleanup = () => activeEffects.forEach(effect => effect.cleanup?.());
  render();
  // Strict Mode replays effects once. State must remain live for the second setup.
  setup();
  cleanup();
  setup();
  await setImmediate();
  render();
  const authorizeButton = controls.find(button => button.children === getI18n().t("direct.trade.confirmOrder"));
  return { authorizeButton, cleanup, render, inputs, timerQueue, controls, forms,
    syncEffects: () => { cleanup(); setup(); },
    calls: () => calls.filter(action => action !== "history") };
}

test("pending confirmation starts promptly, backs off and exposes recovery after a bounded run", async () => {
  const pendingTrade = { ...trade, status: "pending", signature: "fixture-signature" };
  const queue = [];
  const panel = await loadPanel({ reviewTrade: pendingTrade, fakeTimers: queue,
    sign: async () => assert.fail("No wallet prompt expected") });
  await setImmediate();
  for (let round = 0; round < 20; round++) {
    const timer = queue.find(entry => !entry.fired && !entry.cancelled && entry.ms >= 500);
    if (!timer) break;
    timer.fired = true;
    await timer.fn();
    await setImmediate();
  }
  const statuses = panel.calls().filter(action => action === "status").length;
  assert.equal(statuses, 18, "bounded, read-only status checks");
  assert.equal(queue.find(entry => entry.fired)?.ms, 750);
  assert.equal(queue.some(entry => !entry.fired && !entry.cancelled && entry.ms >= 500), false,
    "no queued check timer after the bound");
  assert.match(panel.render(), /direct-progress-confirming/u);
  panel.cleanup();
});

test("new limit-order CTA follows the chosen Buy/Sell side", async () => {
  const panel = await loadPanel({ sign: async () => assert.fail("No prompt expected") });
  const cta = () => panel.render() && panel.controls.find(button => button.children === "Review Buy" || button.children === "Review Sell");
  assert.equal(cta()?.children, "Review Buy");
  const sellToggle = panel.controls.find(button => button.children === "Sell");
  sellToggle.onClick();
  assert.equal(cta()?.children, "Review Sell");
  panel.cleanup();
});

test("fill CTA and selected banner follow the selected order side", async () => {
  const ask = { address: "ask-address", maker: "other", side: "ask", price: "100000", priceDisplay: "0.1",
    remainingLots: "30", remainingBase: "0.3", remainingQuote: "3", lifecycle: "open", expiresAt: null };
  const bid = { ...ask, address: "bid-address", side: "bid" };
  const askPanel = await loadPanel({ orders: [ask], reviewTrade: null, sign: async () => assert.fail("No prompt expected") });
  askPanel.render();
  const askButton = askPanel.controls.find(button => button.className === "direct-rowButton");
  assert.equal(askButton.disabled, false, "eligible ask is selectable");
  askButton.onClick();
  assert.match(askPanel.render(), /Review Buy/u);
  assert.equal(askPanel.controls.find(button => button.children === "Review Buy")?.children, "Review Buy");
  askPanel.cleanup();

  const bidPanel = await loadPanel({ orders: [bid], reviewTrade: null, sign: async () => assert.fail("No prompt expected") });
  bidPanel.render();
  bidPanel.controls.find(button => button.className === "direct-rowButton").onClick();
  const html = bidPanel.render();
  assert.match(html, /Review Sell/u);
  assert.equal(bidPanel.controls.find(button => button.children === "Review Sell")?.children, "Review Sell");
  bidPanel.cleanup();
});

test("Open Orders displays the exact price per dSTOCK with the remaining quantity", async () => {
  const own = { address: "own-address", maker: address, side: "ask", price: "100000", priceDisplay: "0.1",
    remainingLots: "30", remainingBase: "0.3", remainingQuote: "3", lifecycle: "open", expiresAt: null };
  const panel = await loadPanel({ orders: [own], sign: async () => assert.fail("No prompt expected") });
  panel.render();
  const html = panel.render();
  assert.match(html, /Sell<\/span><span>10 dUSDC per dSTOCK<\/span><span>0.3 dSTOCK/u);
  assert.doesNotMatch(html, /0.1 dUSDC per dSTOCK/u);
  panel.cleanup();
});

const sellTrade = { ...trade, id: "sell-id", review: { ...trade.review,
  intent: { operation: "create", side: "ask", price: "100000", lots: "1" } } };
const fillTrade = { ...trade, id: "fill-id", review: { ...trade.review,
  intent: { operation: "fill", order: "ask-address", side: "ask", price: "100000", lots: "1" } } };
const askOrder = { address: "ask-address", maker: "other", side: "ask", price: "100000", priceDisplay: "0.1",
  remainingLots: "30", remainingBase: "0.3", remainingQuote: "3", lifecycle: "open", expiresAt: null };

async function submitTrade({ side = "buy", preparedTrade, active = true, orders = [], prepareReply, submit = true }) {
  let authorizeCalls = 0;
  let signCalls = 0;
  const panel = await loadPanel({
    reviewTrade: null, active, orders,
    prepareReply: prepareReply ?? (() => responds({ active: true, result: preparedTrade })),
    authorize: async () => { authorizeCalls++; return { ...grant, result: { ...trade, ...preparedTrade, status: "signing" } }; },
    sign: async () => { signCalls++; return signed; },
  });
  panel.render();
  const [priceInput, amountInput] = panel.inputs.filter(input => input.inputMode === "decimal");
  priceInput.onChange({ target: { value: "10" } });
  amountInput.onChange({ target: { value: "0.1" } });
  if (side === "sell") panel.controls.find(button => button.children === "Sell").onClick();
  panel.render();
  if (submit) {
    panel.forms[0].onSubmit({ preventDefault() {} });
    await setImmediate();
    panel.render();
  }
  return { panel, authorizeCalls: () => authorizeCalls, signCalls: () => signCalls };
}

test("Sell order: active prepared trade shows an enabled Confirm button and authorizes once", async () => {
  const flow = await submitTrade({ side: "sell", preparedTrade: sellTrade });
  const confirm = flow.panel.controls.find(button => button.children === "Confirm Order");
  assert.ok(confirm, "Confirm your order is rendered for a real prepared trade");
  assert.equal(confirm.disabled, undefined, "the button is enabled");
  assert.equal(flow.panel.controls.some(button => button.children === "Cancel"), true);
  await confirm.onClick();
  assert.equal(flow.authorizeCalls(), 1);
  assert.equal(flow.signCalls(), 1);
  assert.equal(flow.panel.calls().filter(action => action === "authorize").length, 1);
  flow.panel.cleanup();
});

test("Buy order: the same confirmation flow applies", async () => {
  const flow = await submitTrade({ preparedTrade: trade });
  const confirm = flow.panel.controls.find(button => button.children === "Confirm Order");
  assert.ok(confirm);
  await confirm.onClick();
  assert.equal(flow.authorizeCalls(), 1);
  assert.equal(flow.signCalls(), 1);
  flow.panel.cleanup();
});

test("orderbook Fill: the same confirmation flow applies", async () => {
  const flow = await submitTrade({ preparedTrade: fillTrade, orders: [askOrder], submit: false });
  flow.panel.controls.find(button => button.className === "direct-rowButton").onClick();
  flow.panel.render();
  flow.panel.forms[0].onSubmit({ preventDefault() {} });
  await setImmediate();
  flow.panel.render();
  const confirm = flow.panel.controls.find(button => button.children === "Confirm Order");
  assert.ok(confirm);
  await confirm.onClick();
  assert.equal(flow.authorizeCalls(), 1);
  assert.equal(flow.signCalls(), 1);
  flow.panel.cleanup();
});

test("informational preview with trading disabled never exposes Confirm", async () => {
  const flow = await submitTrade({ preparedTrade: trade, active: false,
    prepareReply: () => responds({ active: false, preview: trade.review, result: null }) });
  assert.equal(flow.panel.controls.some(button => button.children === "Confirm Order"), false);
  assert.equal(flow.panel.controls.some(button => button.children === "Cancel"), true);
  flow.panel.cleanup();
});

test("an expired review clears state and permits a fresh preparation", async () => {
  let expired = true;
  const flow = await submitTrade({ preparedTrade: trade,
    prepareReply: () => expired
      ? { ok: false, json: async () => ({ error: "review-unavailable" }) }
      : responds({ active: true, result: trade }) });
  assert.equal(flow.panel.controls.some(button => button.children === "Confirm Order"), false);
  assert.match(flow.panel.render(), /no longer available/u);
  expired = false;
  flow.panel.forms[0].onSubmit({ preventDefault() {} });
  await setImmediate();
  flow.panel.render();
  assert.ok(flow.panel.controls.find(button => button.children === "Confirm Order"));
  flow.panel.cleanup();
});

test("Strict Mode preserves the explicit authorization step and blocks a double click", async () => {
  let signCalls = 0;
  const panel = await loadPanel({ sign: async (_bytes, payer) => {
    assert.equal(payer, address);
    signCalls++;
    return signed;
  } });
  assert.ok(panel.authorizeButton);
  assert.equal(signCalls, 0);
  await Promise.all([panel.authorizeButton.onClick(), panel.authorizeButton.onClick()]);
  assert.equal(signCalls, 1);
  assert.deepEqual(panel.calls(), ["status", "authorize", "submit"]);
  const html = panel.render();
  assert.match(html, /direct-progress-submitted/u);
  assert.doesNotMatch(html, /Order placed successfully/u);
  panel.cleanup();
});

test("a disabled server gate exposes no authorization control", async () => {
  const panel = await loadPanel({ active: false, sign: async () => assert.fail("No wallet prompt") });
  assert.equal(panel.authorizeButton, undefined);
  assert.match(panel.render(), /signing and submission are disabled/u);
  panel.cleanup();
});

test("switching wallets while authorization is pending discards the response", async () => {
  let release;
  const panel = await loadPanel({
    authorize: () => new Promise(resolve => { release = resolve; }),
    sign: async () => assert.fail("Stale wallet was prompted"),
  });
  const authorizing = panel.authorizeButton.onClick();
  await new Promise((resolve) => setTimeout(resolve, 1));
  panel.cleanup();
  release(grant);
  await authorizing;
  assert.deepEqual(panel.calls(), ["status", "authorize"]);
});

test("filling an ask shows payment in dUSDC and receipt in dSTOCK", async () => {
  const fillTrade = { ...trade, review: { ...trade.review,
    intent: { operation: "fill", order: "order-exact", side: "ask", price: "100000", lots: "1" } } };
  const panel = await loadPanel({ reviewTrade: fillTrade, sign: async () => assert.fail("No prompt expected") });
  const html = panel.render();
  const payAt = html.indexOf("Pay");
  assert.match(html.slice(payAt, payAt + 120), /dUSDC/u);
  const receiveAt = html.indexOf("Receive");
  assert.match(html.slice(receiveAt, receiveAt + 120), /dSTOCK/u);
  panel.cleanup();
});

test("malformed price and off-lot amounts show actionable messages", async () => {
  const panel = await loadPanel({ sign: async () => assert.fail("No prompt expected") });
  const [priceInput, amountInput] = panel.inputs.filter(input => input.inputMode === "decimal");
  amountInput.onChange({ target: { value: "0.015" } });
  assert.match(panel.render(), /whole lots of 0.01 dSTOCK/u);
  priceInput.onChange({ target: { value: "abc" } });
  assert.match(panel.render(), /Enter a valid price/u);
  panel.cleanup();
});

test("the user's own order is labelled for screen readers and visually", async () => {
  const ownOrder = { address: "own-order", maker: address, side: "ask", price: "100000",
    priceDisplay: "10", remainingLots: "30", remainingBase: "0.3", remainingQuote: "3",
    lifecycle: "open", expiresAt: null };
  const panel = await loadPanel({ orders: [ownOrder], sign: async () => assert.fail("No prompt expected") });
  const html = panel.render();
  assert.match(html, /aria-label="Your order · Sell/u);
  assert.ok(html.includes('direct-ownBadge" aria-hidden="true">Your order'), "owned row shows a visible badge");
  panel.cleanup();
});

test("switching wallets while the old prompt is open suppresses submission", async () => {
  let release;
  const panel = await loadPanel({ sign: () => new Promise(resolve => { release = resolve; }) });
  const authorizing = panel.authorizeButton.onClick();
  await new Promise((resolve) => setTimeout(resolve, 1));
  panel.cleanup();
  release(signed);
  await authorizing;
  assert.deepEqual(panel.calls(), ["status", "authorize"]);
});

test("only a cryptographically verified sign outcome is submitted", async () => {
  const invalid = await loadPanel({
    sign: async () => ({ status: "invalid-signature", signed: undefined }),
  });
  await invalid.authorizeButton.onClick();
  assert.equal(invalid.calls().includes("submit"), false, "invalid signature is never submitted");
  assert.ok(invalid.calls().includes("discard"), "the review is discarded instead");
  invalid.cleanup();

  const unverified = await loadPanel({
    sign: async () => ({ status: "error", signed: Uint8Array.of(1) }),
  });
  await unverified.authorizeButton.onClick();
  assert.equal(unverified.calls().includes("submit"), false, "unverified bytes are never submitted");
  unverified.cleanup();

  const unsupported = await loadPanel({
    sign: async () => ({ status: "error", code: "unsupported-feature", signed: undefined }),
  });
  await unsupported.authorizeButton.onClick();
  assert.equal(unsupported.calls().includes("submit"), false);
  assert.match(unsupported.render(), /solana:signTransaction/u, "closed code renders actionable copy");
  unsupported.cleanup();

  const wrongNetwork = await loadPanel({
    sign: async () => ({ status: "error", code: "unsupported-network", signed: undefined }),
  });
  await wrongNetwork.authorizeButton.onClick();
  assert.match(wrongNetwork.render(), /Solana Devnet/u, "network code renders actionable copy");
  wrongNetwork.cleanup();
});

test("canceling an order prepares a cancellation even with an empty trading ticket", async () => {
  const ownOrder = { ...askOrder, maker: address };
  const cancellation = { ...trade, id: "cancel-review", review: { ...trade.review,
    intent: { operation: "cancel", order: ownOrder.address }, baseAtoms: null, quoteAtoms: null,
    refundAtoms: "300000", refundMint: config.DIRECT_DSTOCK_MINT } };
  const panel = await loadPanel({ orders: [ownOrder], reviewTrade: null, sign: async () => assert.fail("No prompt expected"),
    prepareReply: intent => {
      assert.equal(intent.operation, "cancel");
      assert.equal(intent.order, ownOrder.address);
      return responds({ active: true, result: cancellation });
    } });
  const cancelOrder = panel.controls.find(button => button.children === "Cancel order");
  assert.equal(cancelOrder.disabled, false);
  cancelOrder.onClick();
  await setImmediate();
  const html = panel.render();
  assert.match(html, /Review Order Cancellation/u);
  assert.match(html, /Confirm Cancellation/u);
  assert.match(html, /0.3 dSTOCK/u);
  panel.controls.find(button => button.children === "Cancel").onClick();
  await setImmediate();
  assert.deepEqual(panel.calls(), ["status", "prepare", "discard"]);
  assert.doesNotMatch(panel.render(), /Review Order Cancellation/u);
  panel.cleanup();
});

test("a verified fallback setup finalizes once and retries the journaled intent without a second signature", async () => {
  const setup = { ...trade, id: "setup-id", review: { ...trade.review, intent: { operation: "setup" }, atomicFallback: "wire-limit" } };
  let signCalls = 0;
  let statusResult = null;
  let original;
  let followUpAttempts = 0;
  const panel = await loadPanel({ reviewTrade: null,
    sign: async () => { signCalls++; return signed; },
    onStatus: () => responds({ active: true, result: statusResult }),
    prepareReply: (intent, payload) => {
      if (!original) {
        original = intent;
        return responds({ active: true, result: { ...setup, followUp: intent } });
      }
      assert.equal(intent, undefined);
      assert.equal(payload.id, setup.id);
      followUpAttempts++;
      if (followUpAttempts === 1) return { ok: false, json: async () => ({ error: "missing-token-account" }) };
      return responds({ active: true, result: { ...trade, setupId: setup.id, review: { ...trade.review, intent: original } } });
    },
    authorize: async () => ({ ...grant, result: { ...setup, status: "signing" } }),
    onSubmit: () => responds({ active: true, result: { ...setup, status: "pending", signature: "setup-signature", followUp: original } }),
  });
  const [price, amount] = panel.inputs;
  price.onChange({ target: { value: "10" } });
  amount.onChange({ target: { value: "0.01" } });
  panel.render();
  panel.forms[0].onSubmit({ preventDefault() {} });
  for (let attempt = 0; attempt < 15 && !panel.calls().includes("prepare"); attempt++) {
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  const fallbackHtml = panel.render();
  const fallbackDialog = fallbackHtml.match(/<dialog[\s\S]*<\/dialog>/u)?.[0] ?? "";
  assert.match(fallbackDialog, /This combination does not fit/u);
  assert.match(fallbackDialog, /Review account setup/u);
  assert.match(fallbackDialog, /Confirm Setup/u);
  assert.match(fallbackDialog, /Set up wallet/u);
  assert.doesNotMatch(fallbackDialog, /Review Buy/u);
  assert.doesNotMatch(fallbackDialog, /Confirm Order/u);
  assert.doesNotMatch(fallbackHtml, /Step 1 of 2/u);
  assert.equal(signCalls, 0, "the fallback review still requires confirmation");
  panel.controls.find(button => button.children === "Confirm Setup").onClick();
  for (let attempt = 0; attempt < 15 && !panel.calls().includes("submit"); attempt++) {
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.match(panel.render(), /Step 1 of 2/u);
  assert.equal(signCalls, 1);
  statusResult = { ...setup, followUp: original, status: "finalized", signature: "setup-signature" };
  panel.syncEffects();
  for (let attempt = 0; attempt < 15 && panel.calls().filter(action => action === "prepare").length < 2; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.match(panel.render(), /Setup finalized\. The required trading accounts could not be verified yet/u);
  panel.controls.find(button => button.children === "Try again").onClick();
  await setImmediate();
  const html = panel.render();
  assert.match(html, /Step 2 of 2/u);
  assert.match(html, /Confirm Order/u);
  assert.equal(signCalls, 1, "setup cannot authorize the follow-up order");
  assert.deepEqual(panel.calls(), ["status", "prepare", "authorize", "submit", "status", "prepare", "prepare"]);
  panel.cleanup();
});

test("an atomic first order is reviewed and approved once with setup included", async () => {
  let signCalls = 0;
  let statusResult = null;
  const atomic = { ...trade, review: { ...trade.review, setupAccounts: 2,
    makerState: "fixture-maker-state", fee: "6000", rent: "2000000" } };
  const pendingAtomic = { ...atomic, status: "pending", signature: "atomic-signature" };
  const panel = await loadPanel({ reviewTrade: null,
    sign: async () => { signCalls++; return signed; },
    onStatus: () => responds({ active: true, result: statusResult }),
    prepareReply: () => responds({ active: true, result: atomic }),
    authorize: async () => ({ ...grant, result: { ...atomic, status: "signing" } }),
    onSubmit: () => responds({ active: true, result: pendingAtomic }),
  });
  const [price, amount] = panel.inputs;
  price.onChange({ target: { value: "10" } });
  amount.onChange({ target: { value: "0.01" } });
  panel.render();
  panel.forms[0].onSubmit({ preventDefault() {} });
  for (let attempt = 0; attempt < 15 && !panel.calls().includes("prepare"); attempt++) {
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  const reviewHtml = panel.render();
  assert.match(reviewHtml, /Review Buy/u);
  assert.match(reviewHtml, /Included in this transaction/u);
  assert.match(reviewHtml, /0\.002 SOL/u);
  assert.doesNotMatch(reviewHtml, /Step 1 of 2/u);
  assert.equal(signCalls, 0, "reviewing never opens the wallet");
  panel.controls.find(button => button.children === "Confirm Order").onClick();
  for (let attempt = 0; attempt < 15 && !panel.calls().includes("submit"); attempt++) {
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  statusResult = pendingAtomic;
  panel.syncEffects();
  assert.equal(signCalls, 1);
  assert.equal(panel.calls().filter(action => action === "prepare").length, 1);
  assert.equal(panel.calls().filter(action => action === "authorize").length, 1);
  assert.equal(panel.calls().filter(action => action === "submit").length, 1);
  panel.cleanup();
});

test("refresh resumes submission, orders status checks, and shows success after authoritative settlement", async () => {
  const queue = [];
  const pendingTrade = { ...trade, status: "pending", signature: "fixture-signature" };
  let response = pendingTrade;
  let snapshots = 0;
  const panel = await loadPanel({ fakeTimers: queue, sign: async () => assert.fail("No wallet prompt expected"),
    onStatus: () => responds({ active: true, result: response }),
  });
  async function checkAs(next) {
    response = next;
    const timer = queue.find(entry => entry.ms >= 500 && !entry.fired && !entry.cancelled);
    assert.ok(timer);
    timer.fired = true;
    await timer.fn();
    await setImmediate();
    snapshots++;
    return panel.render();
  }
  assert.match(panel.render(), /fixture-signature\?cluster=devnet/u);
  assert.match(await checkAs({ ...pendingTrade, chainStatus: "unavailable" }), /RPC is temporarily unavailable/u);
  assert.match(await checkAs({ ...pendingTrade, chainStatus: "confirmed" }), /Waiting for finalization/u);
  assert.match(await checkAs({ ...pendingTrade, chainStatus: "confirmed" }), /Waiting for finalization/u);
  assert.match(await checkAs({ ...pendingTrade, chainStatus: "verifying" }), /DeBro is verifying the transaction/u);
  const stale = await checkAs({ ...pendingTrade, chainStatus: "confirmed" });
  assert.match(stale, /DeBro is verifying the transaction/u);
  assert.doesNotMatch(stale, /direct-progress-success/u);
  assert.match(await checkAs({ ...pendingTrade, status: "finalized" }), /direct-progress-success/u);
  assert.equal(panel.calls().filter(call => call === "status").length, snapshots + 1);
  panel.cleanup();
});

test("a superseded status is ignored and the replacement request waits for it", async () => {
  let release;
  let polls = 0;
  const row = { ...trade, status: "pending", signature: "fixture-signature" };
  const panel = await loadPanel({
    sign: async () => assert.fail("No wallet prompt expected"),
    onStatus() {
      polls++;
      if (polls === 1) return new Promise(resolve => { release = resolve; });
      return responds({ active: true, result: row });
    },
  });
  panel.syncEffects();
  await setImmediate();
  assert.equal(polls, 1);
  release(responds({ active: true, result: { ...row, status: "finalized" } }));
  await setImmediate();
  const html = panel.render();
  assert.equal(polls, 2);
  assert.doesNotMatch(html, /direct-progress-success/u);
  assert.match(html, /fixture-signature\?cluster=devnet/u);
  panel.cleanup();
});

test("dismissed pending toast leaves wallet activity tracking and the Explorer link", async () => {
  const panel = await loadPanel({ reviewTrade: { ...trade, status: "pending", signature: "fixture-signature" },
    sign: async () => assert.fail("Pending recovery does not request a signature") });
  panel.controls.find(button => button.children === "Dismiss").onClick();
  const html = panel.render();
  assert.doesNotMatch(html, /direct-progress-confirming/u);
  assert.match(html, /Pending confirmation/u);
  assert.match(html, /fixture-signature\?cluster=devnet/u);
  assert.ok(!panel.calls().includes("discard"));
  panel.cleanup();
});
