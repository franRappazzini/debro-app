import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import { jsx, jsxs, Fragment } from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import { getI18n } from "../lib/i18n/index.mts";

const source = ts.transpileModule(readFileSync(new URL("../app/broker/account.tsx", import.meta.url), "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
function render(wallet) {
  let index = 0;
  const react = { useState: value => [index++ === 0 ? true : value, () => {}], useRef: () => ({ current: null }), useEffect: () => {} };
  const compiled = { exports: {} };
  vm.runInNewContext(source, { exports: compiled.exports, module: compiled, require: id => {
    if (id === "react") return react;
    if (id === "react-dom") return { flushSync: callback => callback() };
    if (id === "react/jsx-runtime") return { jsx, jsxs, Fragment };
    if (id === "@/app/auth/chain") return { useDevelopmentMainnetReads: () => false };
    if (id === "@privy-io/react-auth") return { usePrivy: () => ({}) };
    if (id.includes("i18n")) return { getI18n };
    if (id.includes("broker-session")) return { useBrokerAccount: () => ({ busy: false, logout() {} }) };
    if (id === "./wallet-session") return { useWalletSession: () => wallet };
    if (id === "./icons" || id === "@/components/ui/Icon") return { default: () => jsx("svg", { "aria-hidden": true }) };
    throw Error(id);
  } });
  return renderToStaticMarkup(jsx(compiled.exports.default, {}));
}
const address = "SysvarC1ock11111111111111111111111111111111";
test("single-wallet account menu shows short address, copy, disabled deposit and logout", () => {
  const html = render({ wallets: [{ address }], selected: { address }, canCopy: true, state: "fresh", canWithdraw: true });
  assert.match(html, /Sysvar…111111/u); assert.doesNotMatch(html, /<select/u); assert.match(html, /Copy wallet address/u);
  assert.match(html, /disabled[^>]*title="Deposits are unavailable/u); assert.match(html, /Sign out/u);
  assert.match(html, /Transfer funds/u); assert.doesNotMatch(html, /disabled[^>]*title="Transfers are unavailable/u);
  assert.doesNotMatch(html, /Signed in securely|Wallet:/u);
});
test("multiple wallets expose a selector and unverified association disables copy", () => {
  const html = render({ wallets: [{ address }, { address: "other" }], selected: null, canCopy: false, state: "select" });
  assert.match(html, /<select/u); assert.match(html, /class="account-copy" disabled="" aria-label="Copy wallet address"/u);
  assert.match(html, /disabled[^>]*title="Transfers are unavailable/u);
});

test("the wallet selector is only enabled with a verified association", () => {
  const base = { wallets: [{ address }, { address: "other" }], selected: null, canCopy: false, state: "select" };
  assert.doesNotMatch(render({ ...base, associationState: "verified" }), /<select[^>]*disabled/u);
  assert.match(render({ ...base, associationState: "unavailable" }), /<select[^>]*disabled/u);
  assert.match(render({ ...base, associationState: "loading" }), /<select[^>]*disabled/u);
});
