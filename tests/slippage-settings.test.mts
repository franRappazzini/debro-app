import assert from "node:assert/strict";
import { test } from "node:test";
import { automaticSlippage, normalizeSlippageSetting, readSlippageSetting, sameSlippageSetting, signedPriceImpactBps, slippageCeilingBps,
  slippageLimits, slippageRequestBps, slippageWarningVisible } from "../lib/transactions/slippage-settings.mts";
import { authorizeSlippage, d4aAuthorization, d4aInvestmentPolicy, d4aManagedSaleAuthorization, proposedInvestmentPolicy } from "../lib/transactions/investment-execution-policy.mts";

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

test("the D4-A authorization revision keeps the campaign key and revalidates Custom durably", () => {
  assert.equal(d4aAuthorization.campaign, d4aInvestmentPolicy.version);
  assert.notEqual(d4aAuthorization.version, d4aInvestmentPolicy.version);
  assert.deepEqual(d4aAuthorization.customSlippage, { minimumBps: 10, maximumBps: 500 });
  // The managed-sale consent is distinct but shares the stable campaign key.
  assert.equal(d4aManagedSaleAuthorization.campaign, d4aInvestmentPolicy.version);
  assert.notEqual(d4aManagedSaleAuthorization.version, d4aAuthorization.version);
  assert.equal(d4aManagedSaleAuthorization.maximumQuotedOutputAtoms, "2000000");
  const exact = { mode: "custom", bps: 500 } as const;
  assert.deepEqual(authorizeSlippage(d4aInvestmentPolicy, exact, d4aAuthorization.version), exact);
  // Custom now requires v2 provenance; a missing revision is never Custom consent.
  assert.throws(() => authorizeSlippage(d4aInvestmentPolicy, exact, undefined), /unsupported-canary-authorization/u);
  // A historical unversioned Auto review remains recoverable and stays Auto.
  assert.deepEqual(authorizeSlippage(d4aInvestmentPolicy, { mode: "auto" }, undefined), { mode: "auto" });
  assert.throws(() => authorizeSlippage(d4aInvestmentPolicy, { mode: "auto" }, "gecko-mainnet-d4a-authorization-v1"),
    /unsupported-canary-authorization/u);
  assert.throws(() => authorizeSlippage(d4aInvestmentPolicy, exact, "gecko-mainnet-d4a-authorization-v1"),
    /unsupported-canary-authorization/u);
  // The stored value itself is range-checked, not just the HTTP parser.
  assert.throws(() => authorizeSlippage(d4aInvestmentPolicy, { mode: "custom", bps: 501 }, d4aAuthorization.version),
    /invalid-slippage-setting/u);
  // A non-D4-A policy keeps the general parser range.
  assert.deepEqual(authorizeSlippage(proposedInvestmentPolicy, exact, undefined), exact);
});
