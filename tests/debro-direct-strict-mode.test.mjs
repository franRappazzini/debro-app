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
const signed = { status: "structurally-valid-unverified", signed: Uint8Array.of(1) };
const grant = { active: true, unsigned: "AQ==", result: { ...trade, status: "signing" } };
const pending = { active: true, result: { ...trade, status: "pending", signature: "fixtureTx" } };
const responds = data => ({ ok: true, json: async () => data });

const compiledCode = ts.transpileModule(
  readFileSync(new URL("../app/debro-direct/direct-trading-panel.tsx", import.meta.url), "utf8"),
  { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
).outputText;

/** Render the real component with controlled hooks and a scripted HTTP boundary. */
async function loadPanel({ sign, active = true, authorize = async () => grant }) {
  let index = 0;
  const state = [];
  const effects = [];
  const controls = [];
  const calls = [];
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
    return inner(tag, props, key);
  };
  const compiled = { exports: {} };
  const sandbox = {
    exports: compiled.exports, module: compiled, Error, AbortController, btoa, setTimeout, clearTimeout,
    fetch: async (url, options) => {
      if (url.includes("/snapshot")) return responds({ walletAddress: address, tokens: [], orders: [] });
      const { action, wallet } = JSON.parse(options.body);
      assert.equal(wallet, address);
      assert.equal(options.headers.Authorization, "Bearer fixture-token");
      calls.push(action);
      if (action === "status") return responds({ active, result: trade });
      if (action === "history") return responds({ active, history: [] });
      if (action === "authorize") return responds(await authorize());
      if (action === "submit") return responds(pending);
      throw new Error("Unexpected request");
    },
    require(name) {
      if (name === "react") return react;
      if (name === "react/jsx-runtime") return { jsx: record(jsx), jsxs: record(jsxs), Fragment };
      if (name === "./transaction-progress") {
        return { default: ({ phase, message }) => jsx("section", { className: `direct-progress-${phase}` }, message ?? phase),
          progressTitle: () => "" };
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
      throw new Error("Unexpected import " + name);
    },
  };
  vm.runInNewContext(compiledCode, sandbox);
  function render() {
    index = 0;
    controls.length = 0;
    return renderToStaticMarkup(jsx(compiled.exports.DirectTradingPanel, { wallet, sign, initial: null }));
  }
  const setup = () => effects.forEach(effect => { effect.cleanup = effect.fn(); });
  const cleanup = () => effects.forEach(effect => effect.cleanup?.());
  render();
  // Strict Mode replays effects once. State must remain live for the second setup.
  setup();
  cleanup();
  setup();
  await setImmediate();
  render();
  const authorizeButton = controls.find(button => button.children === getI18n().t("direct.trade.confirmOrder"));
  return { authorizeButton, cleanup, render, calls: () => calls.filter(action => action !== "history") };
}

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
  assert.match(html, /direct-progress-confirming/u);
  assert.doesNotMatch(html, /Order placed/u);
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
