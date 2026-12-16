import test from "node:test";
import assert from "node:assert/strict";
import { settledCostUsdc } from "../lib/transactions/settled-cost-reference.mts";
test("settled SOL cost uses both USD reference prices and never assumes a USDC peg", () => {
  assert.ok(Math.abs(settledCostUsdc("0.001", { solUsd: 150, usdcUsd: 0.75 })! - 0.2) < 1e-12);
  assert.equal(settledCostUsdc("0", undefined), 0);
  assert.equal(settledCostUsdc("0.001", undefined), null);
  assert.equal(settledCostUsdc("0.001", { solUsd: 150, usdcUsd: 0 }), null);
  assert.equal(settledCostUsdc("1e-3", { solUsd: 150, usdcUsd: 1 }), null);
});
