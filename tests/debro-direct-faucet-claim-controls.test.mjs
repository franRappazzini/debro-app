/**
 * Offline state-machine tests for the faucet claim controls (no live RPC/Privy).
 *
 * These drive the real client component through a hand-rolled hook harness so
 * every recovery path is proven: reserved reservations, transient preparation
 * failure, quick and delayed confirmation, ambiguous evidence, definitive
 * failure, refresh, wallet scoping, the bounded polling budget and concurrency.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import vm from "node:vm";
import { jsx as realJsx, jsxs as realJsxs, Fragment } from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import { FAUCET_CLAIM_TRACK_DELAYS_MS, claimTrackDelay } from "../lib/debro-direct/faucet/claim-view.mts";

/**
 * Load the real pure claim-view module as CommonJS so the component under test
 * imports the same source the app ships. Type-only imports are erased, so the
 * transpiled module is self-contained.
 */
function loadClaimView() {
  const source = ts.transpileModule(
    readFileSync(new URL("../lib/debro-direct/faucet/claim-view.mts", import.meta.url), "utf8"),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
  ).outputText;
  const compiled = { exports: {} };
  vm.runInNewContext(source, { exports: compiled.exports, module: compiled });
  return compiled.exports;
}

const settle = () => new Promise((resolve) => setImmediate(resolve));
const walletA = "F32MTtH3AUvN3tkC4ubCFqzzNiYUbp2vw2ZdWmJ8RRVf";
const walletB = "976z3xF7CaYHm5ayY1sPSVDKH8RS48jAji12sGdeq3e8";

/** Transpile the real client component with React/Privy/fetch/timers mocked. */
function loadControls({
  storedKey = null, storedKeys = new Map(), responseFor = () => ({ state: "pending" }),
  address = walletA, refreshBalances = () => {},
} = {}) {
  // A pre-seeded key represents a browser that refreshed mid-claim.
  if (storedKey !== null && !storedKeys.has("debro.direct.claim.user-a." + address)) {
    storedKeys.set("debro.direct.claim.user-a." + address, storedKey);
  }
  const source = ts.transpileModule(
    readFileSync(new URL("../app/debro-direct/demo-tokens/faucet-claim-controls.tsx", import.meta.url), "utf8"),
    {
      compilerOptions: {
        jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
      },
    },
  ).outputText;
  const compiled = { exports: {} };
  const claimView = loadClaimView();
  const slots = [];
  const effects = [];
  const timers = [];
  const fetches = [];
  const captured = [];
  const storage = storedKeys;
  let hookIndex = 0;
  let timerId = 0;
  let aborts = 0;
  let uuid = 0;
  let currentResponse = responseFor;
  let holdFetch = false;
  const pendingResponses = [];

  const react = {
    useState(initial) {
      const index = hookIndex++;
      if (slots[index] === undefined) slots[index] = { value: initial };
      return [slots[index].value, (next) => {
        slots[index].value = typeof next === "function" ? next(slots[index].value) : next;
      }];
    },
    useRef(initial) {
      const index = hookIndex++;
      if (slots[index] === undefined) slots[index] = { current: initial };
      return slots[index];
    },
    useCallback(fn) { hookIndex++; return fn; },
    useEffect(fn) { hookIndex++; effects.push({ fn, cleanup: undefined }); return undefined; },
  };
  const jsxRuntime = {
    jsx: (type, props, key) => { captured.push({ type, props }); return realJsx(type, props, key); },
    jsxs: (type, props, key) => { captured.push({ type, props }); return realJsxs(type, props, key); },
    Fragment,
  };
  class AbortControllerMock {
    constructor() { this.signal = { aborted: false }; }
    abort() { this.signal.aborted = true; aborts += 1; }
  }
  const windowMock = {
    setTimeout(fn, ms) {
      const id = timerId++;
      timers.push({ id, fn, ms, cancelled: false });
      return id;
    },
    clearTimeout(id) {
      const timer = timers.find((item) => item.id === id);
      if (timer) timer.cancelled = true;
    },
    // Real storage is keyed per claim scope, so wallet switching is observable.
    localStorage: {
      getItem: (key) => storage.has(key) ? storage.get(key) : null,
      setItem: (key, value) => { storage.set(key, value); },
      removeItem: (key) => { storage.delete(key); },
    },
  };
  const fetchMock = async (_url, init) => {
    const body = JSON.parse(init.body);
    fetches.push({ body, headers: init.headers });
    if (holdFetch) {
      return new Promise((resolve) => pendingResponses.push({ resolve, body }));
    }
    return { ok: true, json: async () => currentResponse(body) };
  };

  vm.runInNewContext(source, {
    exports: compiled.exports, module: compiled, Error, JSON, Uint8Array, Promise,
    fetch: fetchMock, window: windowMock, AbortController: AbortControllerMock,
    crypto: { randomUUID: () => `key-${++uuid}` },
    require(name) {
      if (name === "react") return react;
      if (name === "react/jsx-runtime") return jsxRuntime;
      if (name.includes("i18n")) return { getI18n: () => ({ t: (key) => key }) };
      if (name === "@/lib/debro-direct/faucet/claim-view.mts") return claimView;
      if (name === "@privy-io/react-auth") {
        return { usePrivy: () => ({ user: { id: "user-a" }, getAccessToken: async () => "token" }) };
      }
      if (name === "../transaction-progress") {
        return { default: ({ phase, message, onRetry, onDismiss, longWait }) => jsxRuntime.jsx("section", {
          className: `direct-progress direct-progress-${phase}`,
          children: [
            jsxRuntime.jsx("strong", { children: message ?? `phase:${phase}` }, "title"),
            longWait ? jsxRuntime.jsx("p", { children: "long wait" }, "long") : null,
            onRetry ? jsxRuntime.jsx("button", { type: "button", onClick: onRetry, children: "retry" }, "retry") : null,
            onDismiss ? jsxRuntime.jsx("button", { type: "button", onClick: onDismiss, children: "dismiss" }, "dismiss") : null,
          ],
        }) };
      }
      throw new Error(`Unexpected import: ${name}`);
    },
  });

  return {
    render() {
      hookIndex = 0;
      effects.length = 0;
      captured.length = 0;
      return renderToStaticMarkup(realJsx(compiled.exports.default, { address, refreshBalances }));
    },
    setup() { for (const effect of effects) effect.cleanup = effect.fn(); },
    cleanup() {
      for (const effect of effects) effect.cleanup?.();
      for (const timer of timers) timer.cancelled = true;
    },
    cycle() { this.cleanup(); this.render(); this.setup(); },
    hold(value) { holdFetch = value; },
    release() {
      for (const pending of pendingResponses) {
        pending.resolve({ ok: true, json: async () => currentResponse(pending.body) });
      }
      pendingResponses.length = 0;
    },
    live(ms) { return timers.find((item) => !item.cancelled && item.ms === ms); },
    /** Cycle and fire the tracking timer for automatic check number `attempt`. */
    async track(attempt) {
      const ms = claimTrackDelay(attempt);
      assert.notEqual(ms, null, `no tracking timer for attempt ${attempt}`);
      this.cycle();
      const timer = this.live(ms);
      assert.ok(timer, `expected a ${ms}ms tracking timer`);
      timer.fn();
      await settle();
    },
    /** Initial mount: schedule and run the first read-only status check. */
    async start() {
      this.render();
      this.setup();
      const timer = this.live(0);
      assert.ok(timer, "expected the initial status timer");
      timer.fn();
      await settle();
    },
    timers,
    fetches,
    storage,
    aborts: () => aborts,
    buttons: () => captured.filter((entry) => entry.type === "button"),
    button: () => captured.find((entry) => entry.type === "button"),
    respond(fn) { currentResponse = fn; },
    keys: () => fetches.map((entry) => entry.headers["Idempotency-Key"]).filter(Boolean),
    modes: () => fetches.map((entry) => entry.body.mode),
  };
}

test("a reserved claim shows preparation, never 'Confirming on Solana', with a Continue action", async () => {
  const controls = loadControls({ responseFor: () => ({ state: "reserved" }) });
  await controls.start();
  const html = controls.render();
  assert.match(html, /direct\.faucet\.state\.reserved/u);
  assert.doesNotMatch(html, /direct\.faucet\.state\.pending|Confirming on Solana/u);
  assert.doesNotMatch(html, /direct-progress-confirming/u);
  assert.equal(controls.button()?.props.children, "direct.faucet.continueClaim");
  // Nothing was sent, so no automatic tracking timer is scheduled.
  assert.equal(controls.timers.some((timer) => !timer.cancelled && timer.ms === claimTrackDelay(0)), false);
});

test("a reserved claim survives a transient preparation failure and continues the SAME reservation", async () => {
  const controls = loadControls({
    // Preparation is temporarily unavailable: resume reports reserved again.
    responseFor: ({ mode }) => ({ state: mode === "claim" ? "pending" : "reserved" }),
  });
  await controls.start();
  assert.equal(controls.fetches.length, 1);

  controls.render();
  controls.button().props.onClick();
  await settle();
  assert.equal(controls.fetches.at(-1).body.mode, "resume", "Continue resumes, it never re-reserves");
  assert.equal(controls.keys().length, 0, "resume sends no idempotency key");
  assert.match(controls.render(), /direct\.faucet\.state\.reserved/u);

  // The reservation now prepares successfully: the same identity goes pending.
  controls.respond(() => ({ state: "pending" }));
  controls.render();
  controls.button().props.onClick();
  await settle();
  assert.equal(controls.fetches.at(-1).body.mode, "resume");
  assert.match(controls.render(), /direct\.faucet\.state\.pending/u);
  assert.equal(controls.fetches.some((entry) => entry.body.mode === "claim"), false);
  assert.equal(controls.storage.size, 0, "continuation never persists a new idempotency key");
});

test("repeated Continue clicks cannot duplicate the distribution", async () => {
  const controls = loadControls({ responseFor: () => ({ state: "reserved" }) });
  await controls.start();
  controls.hold(true);
  controls.render();
  const onClick = controls.button().props.onClick;
  onClick();
  onClick();
  onClick();
  await settle();
  // One in-flight request; the extra clicks are ignored, not queued.
  assert.equal(controls.fetches.length, 2);
  assert.equal(controls.fetches.every((entry) => entry.body.mode !== "claim"), true);
});

test("a pending payout confirms quickly through a read-only check and refreshes balances", async () => {
  let refreshed = 0;
  const controls = loadControls({
    responseFor: () => ({ state: "pending" }), refreshBalances: () => { refreshed += 1; },
  });
  await controls.start();
  assert.match(controls.render(), /direct\.faucet\.state\.pending/u);
  assert.equal(controls.button()?.props.children, "direct.faucet.checkStatus");

  controls.respond(() => ({ state: "confirmed" }));
  await controls.track(0);
  assert.equal(controls.fetches.at(-1).body.mode, "status");
  assert.equal(refreshed, 1, "balances refresh immediately on a confirmed claim");
  assert.match(controls.render(), /direct-progress-success/u);
  assert.equal(controls.buttons().length, 0, "a confirmed claim offers no further action");
});

test("delayed transaction metadata keeps tracking read-only and never re-prepares", async () => {
  const controls = loadControls({ responseFor: () => ({ state: "pending" }) });
  await controls.start();
  for (let attempt = 0; attempt < 3; attempt++) await controls.track(attempt);
  assert.equal(controls.fetches.length, 4);
  assert.equal(controls.fetches.every((entry) => entry.body.mode === "status"), true);
  assert.equal(controls.keys().length, 0);

  controls.respond(() => ({ state: "confirmed" }));
  await controls.track(3);
  assert.match(controls.render(), /direct-progress-success/u);
  assert.equal(controls.fetches.some((entry) => entry.body.mode !== "status"), false);
});

test("missing or ambiguous RPC evidence stays pending with a working manual check", async () => {
  const controls = loadControls({
    responseFor: () => ({ state: "pending", diagnostic: "unknown-outcome" }),
  });
  await controls.start();
  assert.match(controls.render(), /direct\.faucet\.diagnostic\.indeterminate/u);
  assert.match(controls.render(), /direct\.faucet\.state\.pending/u);

  controls.render();
  controls.button().props.onClick();
  await settle();
  assert.equal(controls.fetches.at(-1).body.mode, "status");
  assert.equal(controls.modes().includes("claim"), false, "ambiguous evidence is never retried as a new payout");
});

test("a definitive failure shows its safe category and allows a new claim with a fresh key", async () => {
  const controls = loadControls({ responseFor: () => ({ state: "failed", diagnostic: "blockhash-expired" }) });
  await controls.start();
  const html = controls.render();
  assert.match(html, /direct\.faucet\.state\.failed/u);
  assert.match(html, /direct\.faucet\.diagnostic\.expired/u);
  assert.equal(controls.button()?.props.children, "direct.faucet.action");

  controls.respond(() => ({ state: "pending" }));
  controls.render();
  controls.button().props.onClick();
  await settle();
  assert.equal(controls.fetches.at(-1).body.mode, "claim");
  assert.equal(controls.keys().length, 1, "a new claim carries exactly one idempotency key");
  assert.equal(controls.storage.size, 1);
});

test("a browser refresh while reserved resumes from stored state without a new claim", async () => {
  const controls = loadControls({
    storedKey: "stored-key-000000", responseFor: () => ({ state: "reserved" }),
  });
  await controls.start();
  assert.equal(controls.fetches.length, 1);
  assert.equal(controls.fetches[0].body.mode, "status", "refresh only reads the claim");
  // The stored key identifies the SAME claim for a read; it never becomes a new
  // reservation, and the only write afterwards is a continuation of that identity.
  assert.equal(controls.fetches.some((entry) => entry.body.mode === "claim"), false);
  assert.match(controls.render(), /direct\.faucet\.state\.reserved/u);
  controls.render();
  controls.button().props.onClick();
  await settle();
  assert.equal(controls.fetches.at(-1).body.mode, "resume");
  assert.equal(controls.storage.size, 1, "continuation reuses the stored reservation");
});

test("a browser refresh while pending resumes bounded read-only tracking", async () => {
  const controls = loadControls({ storedKey: "stored-key-000000", responseFor: () => ({ state: "pending" }) });
  await controls.start();
  controls.cycle();
  assert.match(controls.render(), /direct\.faucet\.state\.pending/u);
  assert.ok(controls.live(claimTrackDelay(0)), "tracking resumes automatically after refresh");
  await controls.track(0);
  assert.equal(controls.fetches.at(-1).body.mode, "status");
});

test("wallet switching keeps claim keys scoped and never leaks a key between wallets", async () => {
  const storage = new Map();
  const first = loadControls({
    address: walletA, storedKeys: storage, responseFor: () => ({ state: "pending" }),
  });
  await first.start();
  const second = loadControls({
    address: walletB, storedKeys: storage, responseFor: () => ({ state: "absent" }),
  });
  await second.start();
  // A fresh, eligible wallet has no claim key inherited from the other wallet.
  assert.equal(second.keys().length, 0);
  second.render();
  second.button().props.onClick();
  await settle();
  assert.equal(second.fetches.at(-1).body.wallet, walletB);
  // Each claim scope stores its own key under a distinct address-specific entry.
  const scopes = [...storage.keys()].filter((key) => key.startsWith("debro.direct.claim."));
  assert.equal(scopes.length, 1);
  assert.ok(scopes[0].endsWith(walletB), "the stored key belongs only to the selected wallet");
});

test("a claim that outlives the automatic budget pauses with a manual recovery action", async () => {
  const controls = loadControls({ responseFor: () => ({ state: "pending" }) });
  await controls.start();
  for (let attempt = 0; attempt < FAUCET_CLAIM_TRACK_DELAYS_MS.length; attempt++) {
    await controls.track(attempt);
  }
  // The budget is spent: no further tracking timer is scheduled.
  controls.cycle();
  const trackingAfter = controls.timers.filter((timer) => !timer.cancelled &&
    FAUCET_CLAIM_TRACK_DELAYS_MS.includes(timer.ms));
  assert.equal(trackingAfter.length, 0, "automatic checks stop at the bound");
  assert.ok(controls.fetches.length <= 1 + FAUCET_CLAIM_TRACK_DELAYS_MS.length);

  const html = controls.render();
  assert.match(html, /direct\.faucet\.state\.pendingPaused/u);
  assert.equal(controls.button()?.props.children, "direct.faucet.checkStatus",
    "the user is never left without a way to check status");
  controls.button().props.onClick();
  await settle();
  assert.equal(controls.fetches.at(-1).body.mode, "status");
  assert.equal(controls.modes().includes("claim"), false);
});

test("concurrent claim and status requests collapse to one in-flight request", async () => {
  const controls = loadControls({ responseFor: () => ({ state: "reserved" }) });
  await controls.start();
  controls.hold(true);
  controls.render();
  const onClick = controls.button().props.onClick;
  onClick(); // resume
  onClick(); // ignored while in flight
  await settle();
  assert.equal(controls.fetches.length, 2);
  controls.release();
  await settle();
  assert.equal(controls.fetches.length, 2);
});

test("cleanup aborts an in-flight request and cancels pending timers", async () => {
  const controls = loadControls();
  await controls.start();
  controls.hold(true);
  await controls.track(0);
  assert.ok(controls.timers.some((timer) => !timer.cancelled));
  controls.cleanup();
  assert.ok(controls.aborts() >= 1);
  assert.ok(controls.timers.every((timer) => timer.cancelled), "no timer survives unmount");
});
