import assert from "node:assert/strict";
import test from "node:test";
import { reviewCost, reviewMinimum, reviewPrimary, reviewTotalRow, type ReviewAmounts } from "../lib/transactions/investment-review.mts";

const costs = (overrides = {}) => ({
  total: "10.50", sponsored: false, additional: "0.02", additionalSol: "0.0001",
  setup: "0", setupSol: "0", setupRequired: false, network: "0.01", networkSol: "0.00005",
  tradingRate: "0.0025", ...overrides,
});

const amounts = (overrides: Partial<ReviewAmounts> = {}): ReviewAmounts => ({
  direction: "buy", input: "10.00", output: "0.5", minimum: "0.49", ...overrides,
});

test("a buy shows the exact authorized USDC debit as the only total", () => {
  const review = amounts({ costs: costs() });
  assert.deepEqual(reviewPrimary(review), { key: "investment.usdcDebit", value: "10.50", cash: true });
  assert.equal(reviewTotalRow(review), null);
});

test("a buy keeps the entered amount distinct when the authorized total differs", () => {
  const review = amounts({ input: "10.00", costs: costs({ total: "10.50" }) });
  assert.equal(reviewPrimary(review).value, "10.50");
  assert.notEqual(reviewPrimary(review).value, review.input);
});

test("a buy without a validated total falls back to the entered amount and marks the total unconfirmed", () => {
  const review = amounts();
  assert.deepEqual(reviewPrimary(review), { key: "investment.buyAmount", value: "10.00", cash: true });
  assert.deepEqual(reviewTotalRow(review), { key: "investment.totalBuy", unconfirmed: true });
  assert.deepEqual(reviewPrimary({ ...review, verifiedTotal: "10.00" }), { key: "investment.usdcDebit", value: "10.00", cash: true });
  assert.equal(reviewTotalRow({ ...review, verifiedTotal: "10.00" }), null);
});

test("a sell shows the exact asset quantity, never the USDC proceeds, as primary", () => {
  const review = amounts({ direction: "sell", input: "1.234", output: "42.00", minimum: "41.50", costs: costs({ total: "42.00" }) });
  assert.deepEqual(reviewPrimary(review), { key: "investment.sellAmount", value: "1.234", cash: false });
  assert.equal(reviewTotalRow(review), null);
});

test("a sell total row only appears when it is a genuinely different amount", () => {
  const review = amounts({ direction: "sell", input: "1.234", output: "42.00", minimum: "41.50" });
  assert.equal(reviewTotalRow({ ...review, verifiedTotal: "42.00" }), null);
  assert.deepEqual(reviewTotalRow({ ...review, verifiedTotal: "41.90" }), { key: "investment.totalSell", value: "41.90" });
});

test("the minimum is labelled verified only from validated evidence and omitted at zero", () => {
  const base = amounts({ minimum: "0.49" });
  assert.deepEqual(reviewMinimum(base), { key: "investment.minimumShares", value: "0.49" });
  assert.deepEqual(reviewMinimum({ ...base, costs: costs() }), { key: "investment.verifiedMinimumShares", value: "0.49" });
  assert.deepEqual(reviewMinimum({ ...base, verifiedTotal: "10" }), { key: "investment.verifiedMinimumShares", value: "0.49" });
  assert.deepEqual(reviewMinimum({ ...base, minimum: "0" }), null);
  assert.deepEqual(reviewMinimum({ ...base, direction: "sell", minimum: "4.9", costs: costs() }),
    { key: "investment.verifiedMinimumProceeds", value: "4.9" });
});

test("additional costs prefer the USDC estimate and keep the exact SOL amount", () => {
  assert.deepEqual(reviewCost("0.02", "0.0001"), { usdc: { value: "0.02", digits: 2 }, sol: "0.0001" });
  assert.deepEqual(reviewCost(null, "0.0001"), { sol: "0.0001" });
  assert.deepEqual(reviewCost("0", "0.0001"), { sol: "0.0001" });
  assert.deepEqual(reviewCost(null), null);
});

test("small nonzero costs never become zero or free", () => {
  // 0.0000001 USDC is below the two-decimal view: keep enough decimals to stay nonzero.
  assert.deepEqual(reviewCost("0.0000001"), { usdc: { value: "0.0000001", digits: 9 }, sol: undefined });
  assert.deepEqual(reviewCost("0.000001"), { usdc: { value: "0.000001", digits: 6 }, sol: undefined });
  // Below one billionth of a USDC the UI states an explicit lower bound.
  assert.deepEqual(reviewCost("0.0000000001"), { usdc: { value: "0.0000000001", digits: "below" }, sol: undefined });
});
