/** Offline state-machine tests for the faucet claim controls (no live RPC/Privy). */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import vm from "node:vm";
import { jsx as realJsx, jsxs as realJsxs, Fragment } from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";

const settle = () => new Promise((resolve) => setImmediate(resolve));

/** Transpile the real client component with React/Privy/fetch/timers mocked. */
function loadControls({ storedKey = null, responseFor = () => ({ state: "pending" }) } = {}) {
  const source = ts.transpileModule(
    readFileSync(new URL("../app/debro-direct/demo-tokens/faucet-claim-controls.tsx", import.meta.url), "utf8"),
    {
      compilerOptions: {
        jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
      },
    },
  ).outputText;
  const compiled = { exports: {} };
  const slots = [];
  const effects = [];
  const timers = [];
  const fetches = [];
  const captured = [];
  let hookIndex = 0;
  let timerId = 0;
  let aborts = 0;
  let uuid = 0;
  let savedKey = storedKey;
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
    localStorage: {
      getItem: () => savedKey,
      setItem: (_key, value) => { savedKey = value; },
      removeItem: () => { savedKey = null; },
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
    exports: compiled.exports, module: compiled, Error, JSON, Uint8Array,
    fetch: fetchMock, window: windowMock, AbortController: AbortControllerMock,
    crypto: { randomUUID: () => `key-${++uuid}` },
    require(name) {
      if (name === "react") return react;
      if (name === "react/jsx-runtime") return jsxRuntime;
      if (name.includes("i18n")) return { getI18n: () => ({ t: (key) => key }) };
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
      return renderToStaticMarkup(realJsx(compiled.exports.default, {
        address: "F32MTtH3AUvN3tkC4ubCFqzzNiYUbp2vw2ZdWmJ8RRVf",
        refreshBalances() {},
      }));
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
    fire(index) {
      const timer = timers.filter((item) => !item.cancelled)[index];
      assert.ok(timer, "expected a scheduled timer");
      timer.fn();
      return timer;
    },
    timers,
    fetches,
    aborts: () => aborts,
    button: () => captured.find((entry) => entry.type === "button"),
    respond(fn) { currentResponse = fn; },
    keys: () => fetches.map((entry) => entry.headers["Idempotency-Key"]).filter(Boolean),
  };
}

test("bounded automatic checks are read-only status requests and never submit a claim", async () => {
  const controls = loadControls({ storedKey: "stored-key-000000" });
  controls.render();
  controls.setup();
  assert.deepEqual(controls.timers.map((item) => item.ms), [0]);
  controls.fire(0); // initial status check
  await settle();
  assert.equal(controls.fetches.length, 1);
  assert.equal(controls.fetches[0].body.mode, "status");

  for (let round = 0; round < 10; round++) {
    controls.cycle();
    const pending = controls.timers.filter((item) => item.ms === 15_000 && !item.cancelled);
    if (pending.length === 0) break;
    controls.fire(controls.timers.filter((item) => !item.cancelled).findIndex((item) => item.ms === 15_000));
    await settle();
  }
  assert.ok(controls.fetches.length <= 9, "at most one initial plus eight automatic checks");
  assert.equal(controls.fetches.every((entry) => entry.body.mode === "status"), true);
  assert.equal(controls.fetches.some((entry) => entry.body.mode === "claim"), false);
  assert.match(controls.render(), /direct\.faucet\.state\.pendingPaused/u);
});

test("read-only checks use distinct copy and a fresh key is used after a definitive failure", async () => {
  const controls = loadControls({
    responseFor: ({ mode }) => ({ state: mode === "status" ? "pending" : "failed" }),
  });
  controls.render();
  controls.setup();
  controls.fire(0);
  await settle();

  controls.hold(true);
  controls.cycle();
  controls.fire(controls.timers.filter((item) => !item.cancelled).findIndex((item) => item.ms === 15_000));
  await settle();
  assert.match(controls.render(), /direct\.faucet\.state\.checking/u);
  controls.release();
  controls.hold(false);
  await settle();

  controls.respond(() => ({ state: "failed" }));
  controls.cycle();
  controls.fire(controls.timers.filter((item) => !item.cancelled).findIndex((item) => item.ms === 15_000));
  await settle();
  controls.cycle();
  controls.button().props.onClick();
  await settle();
  assert.equal(controls.fetches.at(-1).body.mode, "claim");
  assert.equal(controls.fetches.at(-1).body.wallet, "F32MTtH3AUvN3tkC4ubCFqzzNiYUbp2vw2ZdWmJ8RRVf");

  controls.cycle();
  controls.button().props.onClick();
  await settle();
  const keys = controls.keys();
  assert.equal(new Set(keys).size, keys.length, "a retry after failure uses a fresh idempotency key");
});

test("cleanup aborts an in-flight request and cancels pending timers", async () => {
  const controls = loadControls();
  controls.render();
  controls.setup();
  controls.fire(0);
  await settle();
  controls.hold(true);
  controls.cycle();
  controls.fire(controls.timers.filter((item) => !item.cancelled).findIndex((item) => item.ms === 15_000));
  await settle();
  controls.render();
  controls.setup();
  assert.ok(controls.timers.some((item) => item.ms === 15_000 && !item.cancelled));
  controls.cleanup();
  assert.ok(controls.timers.filter((item) => item.ms === 15_000).every((item) => item.cancelled));
  assert.ok(controls.aborts() >= 1);
});
