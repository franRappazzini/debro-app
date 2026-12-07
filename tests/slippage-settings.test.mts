import assert from "node:assert/strict";
import { test } from "node:test";
import { automaticSlippage, normalizeSlippageSetting, readSlippageSetting, sameSlippageSetting, signedPriceImpactBps, slippageCeilingBps,
  slippageLimits, slippageRequestBps, slippageWarningVisible } from "../lib/transactions/slippage-settings.mts";

test("automatic slippage is the default and never becomes a request parameter", () => {
  assert.deepEqual(readSlippageSetting(undefined), automaticSlippage);
  assert.deepEqual(readSlippageSetting(null), automaticSlippage);
  assert.deepEqual(readSlippageSetting({ mode: "auto" }), automaticSlippage);
  assert.equal(slippageRequestBps(automaticSlippage), undefined);
  assert.equal(slippageCeilingBps(automaticSlippage, 100), 100);
  assert.equal(slippageWarningVisible(automaticSlippage), false);
});

test("custom slippage is exact integer basis points from 0.1% to 5%", () => {
  assert.deepEqual(readSlippageSetting({ mode: "custom", bps: 10 }), { mode: "custom", bps: 10 });
  assert.deepEqual(readSlippageSetting({ mode: "custom", bps: 500 }), { mode: "custom", bps: 500 });
  assert.equal(slippageRequestBps({ mode: "custom", bps: 250 }), 250);
  assert.equal(slippageCeilingBps({ mode: "custom", bps: 250 }, 100), 250);
  assert.equal(slippageWarningVisible({ mode: "custom", bps: 100 }), false);
  assert.equal(slippageWarningVisible({ mode: "custom", bps: 101 }), true);
  assert.deepEqual(slippageLimits.presetsBps, [50, 100, 200]);
});

test("custom slippage rejects malformed, fractional and out-of-range values", () => {
  for (const value of [
    { mode: "custom", bps: 9 }, { mode: "custom", bps: 501 }, { mode: "custom", bps: 10.5 },
    { mode: "custom", bps: "100" }, { mode: "custom" }, { mode: "other", bps: 100 },
    { mode: "auto", bps: 100 }, { bps: 100 }, "100", 100, [],
  ]) assert.throws(() => readSlippageSetting(value), /invalid-slippage-setting/u, JSON.stringify(value));
});

test("normalization and replay comparison treat a missing historical value as Auto", () => {
  assert.deepEqual(normalizeSlippageSetting(undefined), automaticSlippage);
  assert.deepEqual(normalizeSlippageSetting({ mode: "custom", bps: 250 }), { mode: "custom", bps: 250 });
  assert.equal(sameSlippageSetting(undefined, automaticSlippage), true);
  assert.equal(sameSlippageSetting(undefined, { mode: "custom", bps: 100 }), false);
  assert.equal(sameSlippageSetting({ mode: "custom", bps: 250 }, { mode: "custom", bps: 250 }), true);
  assert.equal(sameSlippageSetting({ mode: "custom", bps: 250 }, { mode: "custom", bps: 500 }), false);
  assert.equal(sameSlippageSetting({ mode: "custom", bps: 250 }, automaticSlippage), false);
});

test("price impact keeps a neutral zero and a signed non-zero value", () => {
  assert.equal(signedPriceImpactBps(0, false), 0);
  assert.equal(signedPriceImpactBps(0, true), 0);
  assert.equal(signedPriceImpactBps(37, false), -37);
  assert.equal(signedPriceImpactBps(37, true), 37);
  assert.equal(signedPriceImpactBps(37, undefined), -37);
});
