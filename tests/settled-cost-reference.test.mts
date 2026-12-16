import test from "node:test";
import assert from "node:assert/strict";
import { settledCostUsdc, settledJupiterCost, type JupiterCostReference } from "../lib/transactions/settled-cost-reference.mts";
test("settled SOL cost uses both USD reference prices and never assumes a USDC peg", () => {
  assert.ok(Math.abs(settledCostUsdc("0.001", { solUsd: 150, usdcUsd: 0.75 })! - 0.2) < 1e-12);
  assert.equal(settledCostUsdc("0", undefined), 0);
  assert.equal(settledCostUsdc("0.001", undefined), null);
  assert.equal(settledCostUsdc("0.001", { solUsd: 150, usdcUsd: 0 }), null);
  assert.equal(settledCostUsdc("1e-3", { solUsd: 150, usdcUsd: 1 }), null);
});

test("candidate reference arithmetic rounds once from exact SOL and provider decimals in each denomination", () => {
  const reference = {
    provider: "jupiter-price-v3",
    sol: { usdPrice: "1.234564999999999999e2", observedAt: 1, validUntil: 10 },
    usdc: { usdPrice: "0.75", observedAt: 1, validUntil: 10 },
  } satisfies JupiterCostReference;
  assert.deepEqual(settledJupiterCost("0.001", reference, 5), {
    usd: { amount: "0.123456", belowMinimum: false },
    usdc: { amount: "0.164609", belowMinimum: false },
  });
  assert.deepEqual(settledJupiterCost("0.000000001", reference, 5), {
    usd: { amount: "0.000001", belowMinimum: true },
    usdc: { amount: "0.000001", belowMinimum: true },
  });
  assert.deepEqual(settledJupiterCost("0.001", { ...reference, usdc: null }, 5), {
    usd: { amount: "0.123456", belowMinimum: false }, usdc: null,
  });
  for (const conversion of [
    settledJupiterCost("0.001", reference, 10),
    settledJupiterCost("0.001", { ...reference, sol: null }, 5),
    settledJupiterCost("1e-3", reference, 5),
    settledJupiterCost("18446744073.709551616", reference, 5),
  ]) {
    assert.deepEqual(conversion, { usd: null, usdc: null });
  }
});
