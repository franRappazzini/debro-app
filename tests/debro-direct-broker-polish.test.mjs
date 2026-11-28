/** Component-level regression tests for the broker UI polish patch (offline only). */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { jsx as realJsx, jsxs as realJsxs, Fragment } from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import { getI18n } from "../lib/i18n/index.mts";
import * as brokerOrder from "../lib/debro-direct/broker-order.mts";
import * as unitsLib from "../lib/debro-direct/trading-units.mts";
import * as view from "../lib/debro-direct/view.mts";
import * as config from "../lib/debro-direct/config.mts";

const source = ts.transpileModule(
  readFileSync(new URL("../app/debro-direct/direct-trading-panel.tsx", import.meta.url), "utf8"),
  { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
).outputText;

function loadOrderBook() {
  const captured = [];
  const compiled = { exports: {} };
  const record = inner => (tag, props, key) => {
    if (tag === "button") captured.push(props);
    return inner(tag, props, key);
  };
  const sandbox = {
    exports: compiled.exports, module: compiled, Error,
    require(name) {
      if (name === "react/jsx-runtime") return { jsx: record(realJsx), jsxs: record(realJsxs), Fragment };
      if (name.includes("i18n")) return { getI18n };
      if (name.includes("broker-order")) return brokerOrder;
      if (name.includes("trading-units")) return unitsLib;
      if (name.includes("/view")) return view;
      if (name.includes("/config")) return config;
      if (name.includes("trading-intent")) return {};
      if (name.includes("/types")) return {};
      if (name.includes("/wire")) return {};
      if (["next/link", "./demo-market-layout", "./demo-onboarding", "./trade-review-dialog", "./trading-activity"].includes(name)) return { default: () => null };
      if (name.includes("transaction-progress")) return { default: () => null };
      if (name.includes("/wallet/")) return {};
      if (name === "@privy-io/react-auth") return { usePrivy: () => ({}) };
      if (name === "react") return {};
      if (name === "@/lib/data/demo-assets.mts") return { announceDemoAssetsChanged() {} };
      throw new Error(`Unexpected import ${name}`);
    },
  };
  vm.runInNewContext(source, sandbox);
  return { OrderBook: compiled.exports.DirectOrderBook, captured };
}

/** React's static renderer can visit a row twice; unique labels identify real rows. */
function rowButtons(captured) {
  const seen = new Map();
  for (const props of captured) {
    if (props.className === "direct-rowButton" && props["aria-label"]) seen.set(props["aria-label"], props);
  }
  return [...seen.values()];
}

const market = { baseLotSize: "10000", priceTick: "100", baseDecimals: 6, quoteDecimals: 6 };
const order = (address, side, price, maker) => ({
  address, maker, side, price, priceDisplay: "0.1", remainingLots: "30", remainingBase: "0.3",
  remainingQuote: "3", lifecycle: "open", expiresAt: null,
});
const wallet = "F32MTtH3AUvN3tkC4ubCFqzzNiYUbp2vw2ZdWmJ8RRVf";
const ask = order("ask-address", "ask", "100000", "someone-else");
const bid = order("bid-address", "bid", "99000", "another-wallet");
const owned = order("own-address", "ask", "101000", wallet);

test("each order row has exactly one native selection button", () => {
  const { OrderBook, captured } = loadOrderBook();
  const html = renderToStaticMarkup(realJsx(OrderBook, { orders: [ask, bid, owned], wallet, market, onSelect() {} }));
  const buttons = rowButtons(captured);
  assert.equal(buttons.length, 3);
  for (const button of buttons) {
    assert.equal(button.type, "button");
    assert.equal(button.tabIndex, undefined, "native buttons are keyboard focusable");
    assert.match(button["aria-label"], /dUSDC · [\d.]+ dSTOCK/u);
  }
  const rows = html.match(/<tr[^>]+direct-depthRow[\s\S]*?<\/tr>/gu) ?? [];
  assert.equal(rows.length, 3);
  for (const row of rows) assert.equal((row.match(/<button/gu) ?? []).length, 1, "no nested/competing controls");
  assert.ok(html.indexOf("10.1</button>") < html.indexOf("10</button>"), "best ask is nearest the spread");
  assert.ok(html.indexOf("10</button>") < html.indexOf("Spread"), "asks precede the spread");
  assert.ok(html.indexOf("Spread") < html.indexOf("9.9</button>"), "bids follow the spread");
  assert.match(html, /direct-ownBadge/u);
  const ownButton = buttons.find(button => button["aria-label"].includes("Your order"));
  assert.match(ownButton["aria-label"], /Your order/u);
  assert.equal(ownButton.disabled, true, "owned orders cannot start a self-fill");
});

test("a single price-button click selects the exact order once", () => {
  const { OrderBook, captured } = loadOrderBook();
  const selected = [];
  renderToStaticMarkup(realJsx(OrderBook, {
    orders: [ask, bid, owned], wallet, market, onSelect: value => selected.push(value),
  }));
  const askButton = rowButtons(captured).find(button => button["aria-label"].includes("Buy · 10 dUSDC · 0.3 dSTOCK"));
  askButton.onClick();
  assert.equal(selected.length, 1);
  assert.deepEqual(selected[0], ask, "exact order identity is preserved");
});

test("disabled and owned rows never trigger selection", () => {
  const { OrderBook, captured } = loadOrderBook();
  const selected = [];
  renderToStaticMarkup(realJsx(OrderBook, {
    orders: [ask, bid, owned], wallet, market, disabled: true, onSelect: value => selected.push(value),
  }));
  assert.ok(rowButtons(captured).every(button => button.disabled === true));

  const { OrderBook: Enabled, captured: enabledCaptured } = loadOrderBook();
  renderToStaticMarkup(realJsx(Enabled, { orders: [ask, bid, owned], wallet, market, onSelect: value => selected.push(value) }));
  const ownButton = rowButtons(enabledCaptured).find(button => button["aria-label"].includes("Your order"));
  ownButton.onClick();
  assert.equal(selected.length, 0, "self-fill is not offered");
});

test("selected order and depth display come from the supplied order and quantity", () => {
  const { OrderBook } = loadOrderBook();
  const smaller = { ...bid, remainingLots: "15", remainingBase: "0.15" };
  const html = renderToStaticMarkup(realJsx(OrderBook, { orders: [ask, smaller], wallet, market, selected: bid.address, onSelect() {} }));
  assert.match(html, /direct-depth-bid" data-selected="true" style="background-size:50% 100%"/u);
  assert.match(html, /aria-pressed="true" aria-label="Sell/u);
  const empty = renderToStaticMarkup(realJsx(OrderBook, { orders: [], market }));
  assert.match(empty, /No open orders/u);
  assert.doesNotMatch(empty, /direct-depthRow/u);
});
