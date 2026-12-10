import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";

const source = ts.transpileModule(readFileSync(new URL("../components/ui/InvestmentTicket.tsx", import.meta.url), "utf8"),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;

test("the balance retry and input focus actions remain keyboard-operable controls", () => {
  const compiled = { exports: {} }, calls = [];
  const jsx = (type, props) => ({ type, props });
  vm.runInNewContext(source, { module: compiled, exports: compiled.exports, require: id => {
    if (id === "react/jsx-runtime") return { jsx, jsxs: jsx, Fragment: "fragment" };
    return { __esModule: true, default: id, CompactControlGroup: "group" };
  } });
  const tree = compiled.exports.default({ kind: "edit", side: "buy", changeSide() {}, sideLabel: "Side", buy: "Buy", sell: "Sell",
    logo: null, ticker: "X", name: "X", field: { id: "amount", label: "Amount", denomination: "USDC", value: "", change() {}, focus: () => calls.push("focus") },
    balance: { label: "Balance", value: "Unavailable", refresh: { label: "Retry", run: () => calls.push("retry") } },
    percentageLabel: "Percentage", percentages: [], rows: [], status: null, action: { label: "Review", run() {} } });
  const nodes = [];
  const walk = node => { if (!node || typeof node !== "object") return; if (Array.isArray(node)) return node.forEach(walk); nodes.push(node); walk(node.props?.children); };
  walk(tree);
  const field = nodes.find(node => node.type === "./Input");
  const retry = nodes.find(node => node.type === "./Button" && node.props.children === "Retry");
  assert.ok(field); assert.ok(retry);
  field.props.onFocus(); retry.props.onClick();
  assert.deepEqual(calls, ["focus", "retry"]);
});

test("review details render after the summary rows and before validity", () => {
  const compiled = { exports: {} };
  const jsx = (type, props) => ({ type, props });
  vm.runInNewContext(source, { module: compiled, exports: compiled.exports, require: id => {
    if (id === "react/jsx-runtime") return { jsx, jsxs: jsx, Fragment: "fragment" };
    return { __esModule: true, default: id, CompactControlGroup: "group" };
  } });
  const tree = compiled.exports.default({ kind: "review", title: "Review order", headingId: "heading", back: { label: "Back", run() {} },
    sideLabel: "Buy", primary: "10.50", primaryLabel: "Total USDC debit", denomination: "USDC", rows: [],
    details: { type: "details", props: { children: "order and cost details" } },
    validity: { type: "validity", props: { children: "status" } },
    notice: "", instrumentNote: "Instrument note", confirm: "Confirm buy", confirmation: { label: "Confirm buy", run() {} },
    logo: null, ticker: "X", name: "X" });
  const flatten = nodes => (Array.isArray(nodes) ? nodes : [nodes]).flatMap(node =>
    !node ? [] : node.type === "fragment" ? flatten(node.props?.children) : [node]);
  const types = flatten(tree.props.children).map(child => child.type);
  const rows = types.indexOf("./KeyValueList");
  const details = types.indexOf("details");
  const validity = types.indexOf("validity");
  assert.ok(rows > -1 && details > rows && validity > details);
});
