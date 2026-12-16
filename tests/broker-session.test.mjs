import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import test from "node:test";
import ts from "typescript";
import { QueryClient, QueryClientProvider, QueryCache } from "@tanstack/react-query";
import { catalogOptions, clearPrivateQueries, SessionRejected } from "../lib/data/queries.mts";
import { portfolioOptions } from "../lib/data/portfolio.mts";
import { jsx, jsxs } from "react/jsx-runtime";

// Execute the real component/effects with controlled SDK, network, clock and
// browser lifecycle inputs. No provider credentials or live sessions are used.
const source = ts.transpileModule(readFileSync(new URL("../app/auth/broker-session.tsx", import.meta.url), "utf8"), {
  compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
}).outputText;
function harness() {
  const clients = [];
  const hooks = [], effects = [], timers = new Map(), listeners = new Map();
  let cursor = 0, now = 1_000_000, timerId = 0, path = "/";
  let requests = 0, resolveRequest, rejectRequest;
  const redirects = [], reloads = [];
  const sdk = { ready: true, authenticated: true, user: { id: "user-a" }, getAccessToken: async () => "synthetic", logout: async () => {} };
  const react = {
    createContext: () => "AccountContext", useContext: () => null,
    useState(initial) {
      const index = cursor++;
      if (!(index in hooks)) hooks[index] = { value: typeof initial === "function" ? initial() : initial };
      return [hooks[index].value, value => { hooks[index].value = typeof value === "function" ? value(hooks[index].value) : value; }];
    },
    useRef(initial) {
      const index = cursor++;
      if (!(index in hooks)) hooks[index] = { current: initial };
      return hooks[index];
    },
    useEffect(callback, dependencies) {
      const index = cursor++;
      const previous = hooks[index];
      if (!previous || dependencies.some((value, i) => !Object.is(value, previous.dependencies[i]))) {
        effects.push(() => { previous?.cleanup?.(); hooks[index] = { dependencies, cleanup: callback() }; });
      }
    },
  };
  const add = (name, callback) => { if (!listeners.has(name)) listeners.set(name, new Set()); listeners.get(name).add(callback); };
  const remove = (name, callback) => listeners.get(name)?.delete(callback);
  const document = { visibilityState: "visible", documentElement: { style: {} }, addEventListener: add, removeEventListener: remove };
  const window = {
    location: { get pathname() { return path; }, replace: value => redirects.push(value), assign: value => assigns.push(value), reload: () => reloads.push(true) },
    addEventListener: add, removeEventListener: remove,
    setTimeout: (callback, delay) => { timers.set(++timerId, { callback, delay }); return timerId; },
    clearTimeout: id => timers.delete(id),
    setInterval: callback => { timers.set(++timerId, { callback, interval: true }); return timerId; },
    clearInterval: id => timers.delete(id),
  };
  function AuthStatus() {}
  function AuthCard() {}
  function Button() {}
  function StateMessage() {}
  const assigns = [];
  const compiled = { exports: {} };
  vm.runInNewContext(source, {
    exports: compiled.exports, module: compiled, window, document, process: { env: {} }, Date: { now: () => now },
    AbortController,
    fetch: () => { requests++; return new Promise((resolve, reject) => { resolveRequest = resolve; rejectRequest = reject; }); },
    require: name => {
      if (name === "@tanstack/react-query") return { QueryClient: class extends QueryClient { constructor(options) { super(options); clients.push(this); } }, QueryClientProvider, QueryCache };
      if (name.includes("data/queries")) return { catalogOptions: { ...catalogOptions, gcTime: Infinity, queryFn: async () => ({}) }, clearPrivateQueries, SessionRejected };
      if (name.includes("data/portfolio")) return { portfolioOptions: { ...portfolioOptions, gcTime: Infinity, queryFn: async () => ({}) } };
      if (name === "react") return react;
      if (name === "react/jsx-runtime") return { jsx, jsxs };
      if (name === "./chain") return { useDevelopmentMainnetReads: () => false };
      if (name === "@privy-io/react-auth") return { usePrivy: () => sdk };
      if (name === "next/navigation") return { usePathname: () => path };
      if (name.includes("i18n")) return { getI18n: () => ({ t: key => key }) };
      if (name.includes("navigation.mts")) return { loginDestination: value => `/login?next=${encodeURIComponent(value)}` };
      if (name === "@/components/ui/Button") return { default: Button };
      if (name === "@/components/ui/StateMessage") return { default: StateMessage };
      if (name === "@/app/broker/wallet-session") return { WalletSession: ({ children }) => children };
      if (name === "./status") return { default: AuthStatus, AuthCard };
      throw new Error(`Unexpected import ${name}`);
    },
  });
  const render = () => {
    cursor = 0;
    const result = compiled.exports.default({ userId: "user-a", cacheScope: "session-a", initialExpiresAt: 1300, children: "private-content" });
    while (effects.length) effects.shift()();
    return result;
  };
  return {
    sdk, render, document, redirects, assigns, reloads, timers, AuthCard, Button, StateMessage,
    queryClient: () => clients[0],
    private: () => render().props.children?.props?.children?.props?.children === "private-content",
    event: (name, event = {}) => { for (const callback of listeners.get(name) ?? []) callback(event); },
    navigate: value => { path = value; return render(); },
    clock: value => { now = value; },
    requests: () => requests,
    async settle(status = 200, identity = { user: { id: "user-a" }, expiresAt: 1600 }, session = "session-a") {
      resolveRequest({ status, ok: status >= 200 && status < 300, headers: new Headers({ "X-DeBro-Session-Scope": session }), json: async () => identity });
      await new Promise(resolve => setImmediate(resolve));
    },
    async reject() { rejectRequest(new Error("offline")); await new Promise(resolve => setImmediate(resolve)); },
    async flush() { await new Promise(resolve => setImmediate(resolve)); },
  };
}

function findElements(node, type) {
  if (Array.isArray(node)) return node.flatMap(child => findElements(child, type));
  if (!node || typeof node !== "object") return [];
  return [
    ...(node.type === type ? [node] : []),
    ...findElements(node.props?.children, type),
  ];
}

test("focus/foreground and navigation keep the verified shell during a pending recheck", async () => {
  const h = harness();
  assert.ok(h.private());
  await h.flush(); await h.settle();
  assert.ok(h.private());
  const count = h.requests();
  for (const route of ["/discover", "/portfolio", "/assets/apple", "/"]) h.navigate(route);
  await h.flush();
  assert.equal(h.requests(), count, "navigation must not restart the session effect");
  h.event("focus"); h.event("visibilitychange"); h.event("focus");
  assert.ok(h.private(), "pending background checks must retain the same children");
  await h.flush();
  assert.equal(h.requests(), count + 1, "focus and visibility events deduplicate in-flight checks");
  await h.settle();
  assert.ok(h.private()); assert.deepEqual(h.reloads, []); assert.deepEqual(h.redirects, []);
});

test("rejected, mismatched and malformed server sessions hide content and recover to the current route", async () => {
  for (const [status, identity] of [[401, null], [403, null], [200, { user: { id: "user-b" }, expiresAt: 1600 }], [200, { user: { id: "user-a" }, expiresAt: 900 }], [200, { user: { id: "user-a" } }]]) {
    const h = harness(); h.render(); h.navigate("/portfolio");
    await h.flush(); await h.settle(status, identity);
    assert.equal(h.private(), false);
    assert.deepEqual(h.redirects, ["/login?next=%2Fportfolio"]);
  }
});

test("unavailable SDK/network/server verification blocks private content", async () => {
  for (const failure of ["token", "network", "server"]) {
    const h = harness();
    if (failure === "token") h.sdk.getAccessToken = async () => null;
    h.render(); await h.flush();
    if (failure === "network") await h.reject();
    if (failure === "server") await h.settle(503);
    assert.equal(h.private(), false);
  }
});

test("SDK account changes and logout immediately remove private content", async () => {
  for (const change of [sdk => { sdk.user = { id: "user-b" }; }, sdk => { sdk.authenticated = false; }]) {
    const h = harness(); h.render(); change(h.sdk);
    assert.equal(h.private(), false); assert.equal(h.redirects.length, 1);
  }
  const h = harness();
  const tree = h.render();
  h.sdk.logout = () => new Promise(() => {});
  void tree.props.value.logout();
  assert.equal(h.private(), false);
});

test("an obsolete in-flight check cannot restore content after the SDK account changes", async () => {
  const h = harness(); h.render(); await h.flush();
  h.sdk.user = { id: "user-b" };
  assert.equal(h.private(), false);
  await h.settle();
  assert.equal(h.private(), false);
});

test("expiry timer and foreground after a throttled timer block content; BFCache still reauthorizes", () => {
  const h = harness(); h.render();
  h.clock(1_300_001); h.event("focus");
  assert.equal(h.private(), false); assert.equal(h.redirects.length, 1);
  const timed = harness(); timed.render();
  [...timed.timers.values()].find(timer => !timer.interval).callback();
  assert.equal(timed.private(), false); assert.equal(timed.redirects.length, 1);
  const restored = harness(); restored.render();
  restored.event("pagehide"); assert.equal(restored.document.documentElement.style.visibility, "hidden");
  restored.event("pageshow", { persisted: false }); assert.equal(restored.reloads.length, 0);
  restored.event("pageshow", { persisted: true }); assert.equal(restored.reloads.length, 1);
});


test("a private API rejection cancels and clears the session and a pending successful recheck cannot revive it", async () => {
  const h = harness(); h.render(); await h.flush();
  const client = h.queryClient();
  client.setQueryData(portfolioOptions.queryKey, { positions: [{ asset: { ticker: "FIX" }, rawAmount: "100000000" }], walletCount: 1 });
  assert.equal(client.getQueryData(portfolioOptions.queryKey).positions.length, 1);
  await client.fetchQuery({ queryKey: ["private", "rejected"], queryFn: async () => { throw new SessionRejected("expired"); }, retry: false }).catch(() => {});
  assert.equal(h.private(), false);
  assert.equal(client.getQueryCache().getAll().length, 0);
  assert.equal(client.getQueryData(portfolioOptions.queryKey), undefined, "Home and Portfolio must both lose their shared financial data");
  await h.settle();
  assert.equal(h.private(), false, "verification that started before rejection must not restore content");
});

test("SDK account changes dispose the previous account query data", async () => {
  const h = harness(); h.render(); await h.flush();
  h.queryClient().setQueryData(["private", "positions"], { sensitive: "synthetic" });
  h.sdk.user = { id: "user-b" };
  assert.equal(h.private(), false);
  assert.equal(h.queryClient().getQueryCache().getAll().length, 0);
});

test("logout failure keeps private content hidden and retry signs out to login", async () => {
  const h = harness();
  let fails = true;
  h.sdk.logout = async () => { if (fails) throw new Error("offline"); };
  const original = h.render();
  await original.props.value.logout();

  const screen = h.render();
  assert.equal(screen.type, h.AuthCard);
  assert.equal(findElements(screen, h.StateMessage)[0].props.kind, "error");
  assert.equal(findElements(screen, h.StateMessage)[0].props.title, "auth.logoutError");
  const retry = findElements(screen, h.Button)[0];
  assert.equal(retry.props.children, "auth.retry");
  assert.equal(retry.props.fullWidth, true);

  fails = false;
  retry.props.onClick();
  await h.flush();
  assert.deepEqual(h.redirects, ["/login"]);
});

test("session verification outage exposes the existing login recovery destination", async () => {
  const h = harness();
  h.render();
  await h.flush();
  await h.reject();

  const screen = h.render();
  assert.equal(screen.type, h.AuthCard);
  assert.equal(findElements(screen, h.StateMessage)[0].props.kind, "error");
  assert.equal(findElements(screen, h.StateMessage)[0].props.title, "auth.error");
  assert.equal(findElements(screen, h.Button)[0].props.children, "auth.retry");
  findElements(screen, h.Button)[0].props.onClick();
  assert.deepEqual(h.assigns, ["/login?next=%2F"]);
  assert.equal(h.private(), false);
});

test("a rotated authenticated session clears private data even for the same user", async () => {
  const h = harness();
  h.render(); await h.flush();
  h.queryClient().setQueryData(portfolioOptions.queryKey, { positions: ["session-a"] });
  await h.settle(200, { user: { id: "user-a" }, expiresAt: 1600 }, "session-b");
  assert.equal(h.private(), false);
  assert.equal(h.queryClient().getQueryData(portfolioOptions.queryKey), undefined);
  assert.equal(h.reloads.length, 1);
});
