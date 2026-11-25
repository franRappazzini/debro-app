import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { jsx as realJsx, jsxs as realJsxs, Fragment } from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import { getI18n } from "../lib/i18n/index.mts";
import { shortenAddress, walletSetupState } from "../lib/debro-direct/view.mts";
import { visibleValue } from "../lib/debro-direct/wallet/state.mts";

const walletA = "F32MTtH3AUvN3tkC4ubCFqzzNiYUbp2vw2ZdWmJ8RRVf";
const walletB = "976z3xF7CaYHm5ayY1sPSVDKH8RS48jAji12sGdeq3e8";

const prepared = {
  operation: "demo-bid",
  feePayer: walletA,
  recentBlockhash: "11111111111111111111111111111111",
  lastValidBlockHeight: "100",
  byteLength: 279,
  unsignedBase64: "AQ==",
  requiredSigners: [walletA],
  details: { makerStateAddress: "3WJdbWqh4itXsX4BF6yKDLmUD9GPXP2fnhcDsLshitPG" },
  warnings: [],
};

/** Minimal hook runtime: real component code, controlled effect lifecycle. */
function loadPanel({ sign, fetchImpl, rpcConfigured = true }) {
  const slots = [];
  const effects = [];
  const captured = [];
  let hookIndex = 0;
  let lastCallback = null;

  const react = {
    useState(initial) {
      const index = hookIndex++;
      if (slots[index] === undefined) slots[index] = { value: initial };
      const slot = slots[index];
      return [slot.value, (next) => {
        slot.value = typeof next === "function" ? next(slot.value) : next;
      }];
    },
    useRef(initial) {
      const index = hookIndex++;
      if (slots[index] === undefined) slots[index] = { current: initial };
      return slots[index];
    },
    useCallback(fn) {
      hookIndex++;
      lastCallback = fn;
      return fn;
    },
    useEffect(fn) {
      hookIndex++;
      effects.push({ fn, cleanup: undefined });
      return undefined;
    },
  };
  const record = (jsx, tag, props, key) => {
    captured.push({ type: tag, props });
    return jsx(tag, props, key);
  };
  const jsxRuntime = {
    jsx: (type, props, key) => record(realJsx, type, props, key),
    jsxs: (type, props, key) => record(realJsxs, type, props, key),
    Fragment,
  };

  const source = ts.transpileModule(
    readFileSync(new URL("../app/debro-direct/direct-wallet-panel.tsx", import.meta.url), "utf8"),
    {
      compilerOptions: {
        jsx: ts.JsxEmit.ReactJSX,
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    },
  ).outputText;
  const compiled = { exports: {} };
  vm.runInNewContext(source, {
    exports: compiled.exports,
    module: compiled,
    Error,
    fetch: fetchImpl,
    require(name) {
      if (name === "react") return react;
      if (name === "react/jsx-runtime") return jsxRuntime;
      if (name.includes("i18n")) return { getI18n };
      if (name.includes("debro-direct/wire")) {
        return { base64ToBytes: (value) => Uint8Array.from(Buffer.from(value, "base64")) };
      }
      if (name.includes("debro-direct/view")) return { shortenAddress, walletSetupState };
      if (name.includes("debro-direct/rpc-config")) {
        return {
          readDevnetRpcConfig: () => rpcConfigured
            ? { ok: true, endpoints: { httpUrl: "https://rpc.example", websocketUrl: "wss://rpc.example" } }
            : { ok: false, reason: "missing-http-url" },
        };
      }
      if (name.includes("privy-adapter")) {
        return { useDirectSolanaWallet: () => ({
          ready: true, authenticated: true, wallets: [], selected: null,
          connect: () => {}, select: () => {}, sign,
        }) };
      }
      if (name.includes("wallet/state")) {
        return { isStaleRequest: (a, b) => a !== b, visibleValue };
      }
      throw new Error(`Unexpected import: ${name}`);
    },
  });

  const render = (address) => {
    hookIndex = 0;
    effects.length = 0;
    captured.length = 0;
    lastCallback = null;
    const html = renderToStaticMarkup(realJsx(compiled.exports.PreparePanel, { address, sign }));
    return html;
  };
  const setupAll = () => { for (const effect of effects) effect.cleanup = effect.fn(); };
  const cleanupAll = () => { for (const effect of effects) effect.cleanup?.(); };
  const strictModeCycle = () => { setupAll(); cleanupAll(); setupAll(); };
  const click = async () => {
    const button = captured.find((entry) => entry.type === "button" && entry.props.onClick);
    assert.ok(button, "prepare button was rendered");
    assert.ok(lastCallback, "useCallback captured the prepare handler");
    await lastCallback();
  };
  const snapshot = () => structuredClone(slots.map((slot) => slot.value ?? null));

  return { render, setupAll, cleanupAll, strictModeCycle, click, snapshot, slots, effects, captured, fetchImpl };
}

test("PreparePanel updates its result after a Strict Mode setup/cleanup/setup cycle", async () => {
  let signCalls = 0;
  const sign = async (_bytes, signer) => {
    signCalls += 1;
    assert.equal(signer, walletA);
    return {
      status: "structurally-valid-unverified",
      inspection: { signature: "abc", cryptographicallyVerified: false },
      message: "structurally valid",
    };
  };
  const fetchImpl = async () => ({ ok: true, json: async () => prepared });
  const panel = loadPanel({ sign, fetchImpl });
  panel.render(walletA);
  panel.strictModeCycle();
  await panel.click();
  assert.equal(signCalls, 1);
  assert.equal(panel.slots[4].current, true, "ref is true while mounted after Strict Mode cycle");

  const html = panel.render(walletA);
  assert.match(html, /Structurally valid signed v0 response/u);
  assert.match(html, /NOT cryptographically verified/u);
  assert.doesNotMatch(html, /verified signature/u);

  // Prepared state is bound to wallet A and hidden for wallet B.
  assert.ok(visibleValue(panel.slots[0].value, walletA));
  assert.equal(visibleValue(panel.slots[0].value, walletB), null);
});

test("PreparePanel discards async results that resolve after unmount", async () => {
  let signCalls = 0;
  const sign = async () => { signCalls += 1; return { status: "error", inspection: null, message: "late" }; };
  let resolveFetch;
  const fetchImpl = () => new Promise((resolve) => { resolveFetch = resolve; });
  const panel = loadPanel({ sign, fetchImpl });
  panel.render(walletA);
  panel.strictModeCycle();
  const pending = panel.click();
  const afterStart = panel.snapshot();
  panel.cleanupAll();
  assert.equal(panel.slots[4].current, false, "ref is false after cleanup");
  resolveFetch({ ok: true, json: async () => prepared });
  await pending;
  assert.deepEqual(panel.snapshot(), afterStart, "late response did not change mounted state");
  assert.equal(signCalls, 0, "unmounted panel never requested a signature");
});

test("the panel has no automatic signing or broadcast path", () => {
  const source = readFileSync(
    new URL("../app/debro-direct/direct-wallet-panel.tsx", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(source, /signAndSendTransaction|sendTransaction|broadcast\(/u);
});

test("missing RPC configuration disables signing and never fetches or signs", async () => {
  let signCalls = 0;
  let fetchCalls = 0;
  const panel = loadPanel({
    rpcConfigured: false,
    sign: async () => { signCalls += 1; return { status: "error", inspection: null, message: "unexpected" }; },
    fetchImpl: async () => { fetchCalls += 1; return { ok: true, json: async () => prepared }; },
  });
  const html = panel.render(walletA);
  assert.match(html, /Devnet signing is unavailable/u);
  const button = panel.captured.find((entry) => entry.type === "button" && entry.props.onClick);
  assert.ok(button?.props.disabled, "the prepare button is disabled");
  panel.strictModeCycle();
  await panel.click();
  assert.equal(signCalls, 0);
  assert.equal(fetchCalls, 0);
  assert.equal(panel.slots[0].value, null, "no prepared bytes were stored");
});

test("a signing failure is shown inline without a full-page crash", async () => {
  const panel = loadPanel({
    sign: async () => { throw new Error("rpc request failed"); },
    fetchImpl: async () => ({ ok: true, json: async () => prepared }),
  });
  panel.render(walletA);
  panel.strictModeCycle();
  await panel.click();
  const html = panel.render(walletA);
  assert.match(html, /rpc request failed/u);
  assert.doesNotMatch(html, /No operation prepared yet/u);
  assert.equal(visibleValue(panel.slots[0].value, walletA)?.operation, "demo-bid");
});

test("no developer-only signing claim or raw onboarding JSON is rendered", () => {
  const source = readFileSync(
    new URL("../app/debro-direct/direct-wallet-panel.tsx", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(source, /direct\.signing\.finding|JSON\.stringify\(state\.data\.onboarding\)/u);
});
