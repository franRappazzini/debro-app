import assert from "node:assert/strict";
import test from "node:test";
import {
  canConfirmOrder, createIntent, displayedTotal, fillIntent, fillSide, intentActionSide, reviewLabelKey,
  reviewPaysBase, selectionValues, sortBook, userActionSide, visibleCopyFeedback,
} from "../lib/debro-direct/broker-order.mts";
import {
  atomsToDecimal, decimalToAtoms, pricePerLotAtomsToPerStock, pricePerStockToPerLotAtoms,
  stockAmountToLots, totalFromAtoms,
} from "../lib/debro-direct/trading-units.mts";
import type { DirectOrderDTO } from "../lib/debro-direct/types.mts";

const units = { baseLotSize: "10000", priceTick: "100", baseDecimals: 6, quoteDecimals: 6 } as const;
const order = (address: string, side: "ask" | "bid", price: string, remainingLots: string): DirectOrderDTO => ({
  address, maker: "maker" + address, side, price, priceDisplay: price,
  remainingLots, remainingBase: atomsToDecimal(BigInt(remainingLots) * BigInt(units.baseLotSize), 6),
  remainingQuote: totalFromAtoms(BigInt(price), BigInt(remainingLots), units),
  lifecycle: "open", expiresAt: null,
});

test("decimal conversion is exact and never rounds", () => {
  assert.equal(decimalToAtoms("10.25", 6), BigInt(10_250_000));
  assert.equal(decimalToAtoms("0.0000001", 6), null);
  assert.equal(decimalToAtoms("1e-4", 6), null);
  assert.equal(atomsToDecimal("10250000", 6), "10.25");
  assert.equal(atomsToDecimal("100", 6), "0.0001");
  assert.equal(atomsToDecimal("1000000", 0), "1000000");
});

test("displayed dUSDC per dSTOCK converts exactly to protocol price per lot", () => {
  // 10.00 dUSDC per dSTOCK = 0.10 dUSDC per 0.01 dSTOCK lot = 100000 atoms per lot.
  assert.equal(pricePerStockToPerLotAtoms("10.00", units), BigInt(100_000));
  assert.equal(pricePerStockToPerLotAtoms("10.005", units), BigInt(100_050));
  assert.deepEqual(createIntent("bid", "10.005", "0.10", units), { error: "invalid-tick" }, "half-tick increments are rejected");
  assert.equal(pricePerLotAtomsToPerStock("100000", units), "10");
  assert.equal(stockAmountToLots("0.10", units), BigInt(10));
  assert.equal(stockAmountToLots("0.015", units), null, "partial lots are rejected");
  assert.equal(totalFromAtoms(BigInt(100_000), BigInt(10), units), "1");
});

test("new limit orders reject unsupported increments with a clear code", () => {
  assert.deepEqual(createIntent("bid", "10.00", "0.10", units), {
    intent: { operation: "create", side: "bid", price: "100000", lots: "10" },
    priceAtoms: BigInt(100_000), lots: BigInt(10), total: "1",
  });
  assert.deepEqual(createIntent("bid", "10.005", "0.10", units), { error: "invalid-tick" });
  assert.deepEqual(createIntent("bid", "10.00", "0.015", units), { error: "invalid-amount" });
  assert.deepEqual(createIntent("bid", "abc", "0.10", units), { error: "invalid-price" });
  assert.equal(displayedTotal(BigInt(100_000), BigInt(3), units), "0.3");
});

test("book sorting, spread and display totals use only supplied orders", () => {
  const asks = [order("a2", "ask", "105000", "20"), order("a1", "ask", "102000", "30")];
  const bids = [order("b1", "bid", "100000", "40"), order("b2", "bid", "98000", "15")];
  const book = sortBook([...bids, ...asks], units);
  assert.deepEqual(book.asks.map(item => item.address), ["a1", "a2"]);
  assert.deepEqual(book.bids.map(item => item.address), ["b1", "b2"]);
  assert.equal(book.spread, "0.2");
  assert.equal(sortBook([], units).spread, null);
  assert.equal(sortBook(asks, units).spread, null, "no spread without a bid");
  assert.equal(sortBook([order("x", "ask", "1000000", "1"), order("y", "bid", "1000000", "1")], units).spread, "0");
  assert.equal(sortBook([order("x", "ask", "99000", "1"), order("y", "bid", "100000", "1")], units).spread, "-0.1");
});

test("selecting an ask prepares a buy fill pinned to the exact order", () => {
  const ask = order("order-exact-1", "ask", "100000", "30");
  assert.equal(fillSide("ask"), "bid");
  assert.equal(fillSide("bid"), "ask");
  assert.deepEqual(selectionValues(ask, units), { side: "bid", price: "10", amount: "0.3" });
  assert.deepEqual(fillIntent(ask, BigInt(10)), {
    operation: "fill", order: "order-exact-1", side: "ask", price: "100000", lots: "10",
  });
  const twin = order("order-exact-2", "ask", "100000", "30");
  const first = fillIntent(ask, BigInt(1));
  const second = fillIntent(twin, BigInt(1));
  assert.equal(first.operation === "fill" && second.operation === "fill", true);
  if (first.operation === "fill" && second.operation === "fill") {
    assert.notEqual(first.order, second.order, "same price never collapses two orders");
  }
});

test("fill review payment direction follows the user action, not the raw order side", () => {
  const ask = order("ask", "ask", "100000", "10");
  const bid = order("bid", "bid", "100000", "10");
  assert.equal(reviewPaysBase(fillIntent(ask, BigInt(1))), false, "buying an ask pays dUSDC");
  assert.equal(reviewPaysBase(fillIntent(bid, BigInt(1))), true, "selling into a bid pays dSTOCK");
  assert.equal(reviewPaysBase({ operation: "create", side: "ask", price: "100000", lots: "1" }), true);
  assert.equal(reviewPaysBase({ operation: "create", side: "bid", price: "100000", lots: "1" }), false);
});

test("Buy/Sell labels follow the user action for new orders and fills", () => {
  assert.equal(userActionSide(null, "bid"), "bid");
  assert.equal(userActionSide(null, "ask"), "ask");
  assert.equal(userActionSide("ask", "bid"), "bid", "selecting an ask is a Buy");
  assert.equal(userActionSide("bid", "ask"), "ask", "selecting a bid is a Sell");
  assert.equal(reviewLabelKey(userActionSide(null, "bid")), "direct.form.reviewBuy");
  assert.equal(reviewLabelKey(userActionSide(null, "ask")), "direct.form.reviewSell");
  assert.equal(reviewLabelKey(userActionSide("ask", "ask")), "direct.form.reviewBuy");
  assert.equal(reviewLabelKey(userActionSide("bid", "bid")), "direct.form.reviewSell");
  assert.equal(intentActionSide({ operation: "create", side: "bid", price: "1", lots: "1" }), "bid");
  assert.equal(intentActionSide(fillIntent(order("ask", "ask", "100000", "1"), BigInt(1))), "bid");
  assert.equal(intentActionSide(fillIntent(order("bid", "bid", "100000", "1"), BigInt(1))), "ask");
});

test("only a real, active, wallet-owned prepared trade can be confirmed", () => {
  const ctx = {
    trade: { id: "id", status: "prepared", review: { wallet: "owner" } },
    wallet: "owner", active: true, devnet: true, busy: false, uncertain: false, informationalPreview: false,
  };
  assert.equal(canConfirmOrder(ctx), true);
  assert.equal(canConfirmOrder({ ...ctx, trade: { ...ctx.trade, status: "signing" } }), false);
  assert.equal(canConfirmOrder({ ...ctx, trade: null }), false);
  assert.equal(canConfirmOrder({ ...ctx, wallet: "other" }), false);
  assert.equal(canConfirmOrder({ ...ctx, active: false }), false);
  assert.equal(canConfirmOrder({ ...ctx, devnet: false }), false);
  assert.equal(canConfirmOrder({ ...ctx, busy: true }), false);
  assert.equal(canConfirmOrder({ ...ctx, uncertain: true }), false);
  assert.equal(canConfirmOrder({ ...ctx, informationalPreview: true }), false);
});

test("copy feedback is scoped to the wallet that produced it", () => {
  assert.equal(visibleCopyFeedback(null, "wallet"), null);
  assert.equal(visibleCopyFeedback({ address: "wallet", state: "copied" }, "wallet"), "copied");
  assert.equal(visibleCopyFeedback({ address: "wallet", state: "copied" }, "other"), null);
  assert.equal(visibleCopyFeedback({ address: "wallet", state: "error" }, "wallet"), "error");
});

test("partial fills and missing liquidity leave the form usable", () => {
  const partial = order("partial", "ask", "100000", "3");
  const lots = stockAmountToLots("0.02", units)!;
  assert.ok(lots <= BigInt(partial.remainingLots), "adjusted quantity stays within remaining amount");
  const empty = createIntent("bid", "10", "0", units);
  assert.equal("error" in empty && empty.error === "invalid-amount", true);
  assert.equal(sortBook([], units).asks.length, 0);
});
