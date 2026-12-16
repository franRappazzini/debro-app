import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";

const jsx = (type, props) => ({ type, props });
function find(node, predicate) {
  if (!node || typeof node !== "object") return null;
  if (predicate(node)) return node;
  const children = node.props?.children;
  for (const child of Array.isArray(children) ? children : [children]) { const found = find(child, predicate); if (found) return found; }
  return null;
}
function load(path, overrides) {
  const source = ts.transpileModule(readFileSync(new URL(path, import.meta.url), "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const compiled = { exports: {} };
  vm.runInNewContext(source, { process: { env: {} }, exports: compiled.exports, module: compiled, require: id => {
    if (id === "next/navigation") return {};
  if (id === "react/jsx-runtime") return { jsx, jsxs: jsx, Fragment: "fragment" };
    if (id in overrides) return overrides[id];
    if (id === "@privy-io/react-auth") return { useModalStatus: () => ({ isOpen: false }), usePrivy: () => ({ user: { linkedAccounts: [] } }), useWalletActions: () => ({ getAction: async () => ({}), listActions: async () => ({ data: [] }) }) };
    if (id.includes("i18n")) return { getI18n: () => ({ t: key => key }) };
    if (id.includes("Button") || id.includes("Icon") || id === "./icons") return { default: "button" };
    throw Error(id);
  } });
  return compiled.exports;
}
test("Home/Portfolio funds and account menu call the same shared handler; menu closes first", () => {
  const order = [];
  const wallet = { canFund: true, canWithdraw: true, state: "fresh", selected: { address: "owned", solLamports: "0", usdcAvailableAtoms: "0" }, wallets: [],
    openFunding: async () => { order.push("fund"); }, openWithdraw: async () => { order.push("withdraw"); } };
  const react = { createContext: () => ({}), useContext: () => wallet, useEffect: () => {}, useRef: () => ({ current: null }), useCallback: callback => callback, useMemo: factory => factory(), useState: value => [value === false ? true : value, next => { if (next === false) order.push("close"); }] };
  const funds = load("../app/broker/wallet-session.tsx", { react, "@tanstack/react-query": {}, "@privy-io/react-auth/solana": { useWallets: () => ({ ready: true, wallets: [] }) }, "@/lib/portfolio/funds-view.mts": { formatAtoms: () => "0" }, "@/lib/portfolio/funding-preview.mts": {}, "@/lib/portfolio/transfer-preview.mts": {}, "@/lib/data/portfolio.mts": {}, "@/lib/data/queries.mts": {}, "@/lib/data/wallet-pnl.mts": { walletPnlBaseKey: wallet => ["private", "wallet-pnl", wallet] }, "./transfer-dialog": {} });
  const fundAction = find(funds.WalletFunds(), node => node.props?.onClick && node.props.children === "wallet.deposit.title");
  assert.ok(fundAction); fundAction.props.onClick(); assert.equal(order.pop(), "fund");
  const withdrawAction = find(funds.WalletFunds(), node => node.props?.onClick && node.props.children === "wallet.withdraw.title");
  assert.ok(withdrawAction);
  withdrawAction.props.onClick({ currentTarget: { focus: () => order.push("focus") } });
  assert.deepEqual(order.splice(0), ["focus", "withdraw"]);
  const account = load("../app/broker/account.tsx", { react, "react-dom": { flushSync: callback => callback() }, "../auth/broker-session": { useBrokerAccount: () => ({ logout() {}, busy: false }) }, "./wallet-session": { useWalletSession: () => wallet } });
  const accountAction = find(account.default(), node => node.props?.className === "account-menu-action" && node.props.children?.[1]?.props?.children === "wallet.deposit.title");
  assert.ok(accountAction); accountAction.props.onClick(); assert.equal(order.join(","), "close,fund");
  const accountWithdraw = find(account.default(), node => node.props?.className === "account-menu-action" && node.props.children?.[1]?.props?.children === "wallet.withdraw.title");
  assert.ok(accountWithdraw); accountWithdraw.props.onClick(); assert.equal(order.join(","), "close,fund,close,withdraw");
});
