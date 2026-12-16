import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { jsx, jsxs, Fragment } from "react/jsx-runtime";
import { getI18n } from "../lib/i18n/index.mts";

const source = ts.transpileModule(readFileSync(new URL("../app/auth/access.tsx", import.meta.url), "utf8"), {
  compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
}).outputText;

function harness({ configured = true, ready = true } = {}) {
  const states = [];
  let cursor = 0;
  let loginCalls = 0;
  let onLoginError;
  const sdk = {
    ready,
    authenticated: false,
    user: null,
    getAccessToken: async () => null,
    logout: async () => {},
  };
  const react = {
    useState(initial) {
      const index = cursor++;
      if (!(index in states)) states[index] = typeof initial === "function" ? initial() : initial;
      return [states[index], value => { states[index] = typeof value === "function" ? value(states[index]) : value; }];
    },
    useEffect() {},
  };
  function AuthStatus() {}
  function AuthCard() {}
  function Button() {}
  function StateMessage() {}
  const compiled = { exports: {} };

  vm.runInNewContext(source, {
    exports: compiled.exports,
    module: compiled,
    process: { env: { NEXT_PUBLIC_PRIVY_APP_ID: configured ? "synthetic-app-id" : "" } },
    require: name => {
      if (name === "react") return react;
      if (name === "react/jsx-runtime") return { jsx, jsxs, Fragment };
      if (name === "@privy-io/react-auth") return {
        usePrivy: () => sdk,
        useLogin: options => {
          onLoginError = options.onError;
          return { login: () => { loginCalls++; } };
        },
      };
      if (name === "@/components/ui/Button") return { default: Button };
      if (name === "@/components/ui/StateMessage") return { default: StateMessage };
      if (name === "@/lib/i18n/index.mts") return { getI18n };
      if (name === "./status") return { default: AuthStatus, AuthCard };
      throw new Error(`Unexpected import ${name}`);
    },
  });

  return {
    AuthCard,
    AuthStatus,
    Button,
    StateMessage,
    sdk,
    loginCalls: () => loginCalls,
    onLoginError: () => onLoginError,
    render() {
      cursor = 0;
      const entry = compiled.exports.default({ destination: "/" });
      if (entry.type === AuthCard || entry.type === AuthStatus) return entry;
      cursor = 0;
      return entry.type(entry.props);
    },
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

test("auth card shows the development notice outside the Mainnet canary", () => {
  const cardSource = ts.transpileModule(readFileSync(new URL("../app/auth/status.tsx", import.meta.url), "utf8"), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  }).outputText;
  for (const flag of [undefined, "false", "true"]) {
    const compiled = { exports: {} };
    vm.runInNewContext(cardSource, {
      exports: compiled.exports, module: compiled, process: { env: { NEXT_PUBLIC_DEBRO_CANARY: flag } },
      require: name => {
        if (name === "react/jsx-runtime") return { jsx, jsxs, Fragment };
        if (name === "@/components/ui/Skeleton" || name === "@/components/ui/Surface") return { default: () => null };
        if (name === "@/lib/i18n/index.mts") return { getI18n };
        throw new Error(`Unexpected import ${name}`);
      },
    });
    const card = compiled.exports.AuthCard({ heading: "Sign in" });
    const notices = findElements(card, "p").filter(element => element.props.className === "auth-note");
    assert.equal(notices.length, flag === "true" ? 0 : 1);
    if (notices.length) assert.equal(notices[0].props.children, "Development environment. Trading is unavailable.");
  }
});

test("missing Privy configuration renders an unavailable card without a sign-in action", () => {
  const h = harness({ configured: false });
  const screen = h.render();
  assert.equal(screen.type, h.AuthCard);
  assert.equal(screen.props.heading, "Sign-in unavailable");
  assert.equal(screen.props.description, "Sign-in is temporarily unavailable. Please try again later.");
  assert.equal(findElements(screen, h.Button).length, 0);
});

test("unready sessions stay on the accessible loading state without exposing private content", () => {
  const h = harness({ ready: false });
  const screen = h.render();
  assert.equal(screen.type, h.AuthStatus);
  assert.equal(screen.props.children, undefined);
});

test("the primary Sign in action calls the existing Privy callback and reports callback errors", () => {
  const h = harness();
  let screen = h.render();
  let button = findElements(screen, h.Button)[0];
  assert.equal(button.props.children, "Sign in");
  assert.equal(button.props.fullWidth, true);
  assert.equal(button.props.size, "lg");
  button.props.onClick();
  assert.equal(h.loginCalls(), 1);

  h.onLoginError()();
  screen = h.render();
  assert.equal(findElements(screen, h.StateMessage)[0].props.kind, "error");
  assert.equal(findElements(screen, h.StateMessage)[0].props.title, "We couldn’t sign you in. Please try again.");
  button = findElements(screen, h.Button)[0];
  button.props.onClick();
  assert.equal(h.loginCalls(), 2);
});
