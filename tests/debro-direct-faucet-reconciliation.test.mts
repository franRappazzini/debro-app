import assert from "node:assert/strict";
import test from "node:test";
import {
  classifySignatureStatus, reconcileClaim, verifyDeliveredBalances,
} from "../lib/debro-direct/faucet/reconciliation.mts";

test("HTTP success or a pending signature is never reported as delivered", () => {
  assert.equal(classifySignatureStatus(null), "uncertain");
  assert.equal(classifySignatureStatus(undefined, true), "uncertain");
  assert.equal(classifySignatureStatus({ err: null, confirmationStatus: "processed" }), "uncertain");
  assert.equal(classifySignatureStatus({ err: null, confirmationStatus: "confirmed" }), "confirmed");
  assert.equal(classifySignatureStatus({ err: { InstructionError: [0, "x"] }, confirmationStatus: "finalized" }), "failed");
  assert.equal(reconcileClaim("confirmed", true), "delivered");
  assert.equal(reconcileClaim("confirmed", false), "needs-review");
  assert.equal(reconcileClaim("uncertain", true), "needs-review");
  assert.equal(reconcileClaim("failed", true), "failed");
});

test("exact per-token deltas are required; partial or wrong amounts fail", () => {
  const deltas = { dSTOCK: { before: BigInt(100), after: BigInt(2_000_100) }, dUSDC: { before: BigInt(0), after: BigInt(20_000_000) } };
  const expected = { dSTOCK: BigInt(2_000_000), dUSDC: BigInt(20_000_000) };
  assert.equal(verifyDeliveredBalances(deltas, expected), true);
  assert.equal(verifyDeliveredBalances({ ...deltas, dUSDC: { before: BigInt(0), after: BigInt(19_999_999) } }, expected), false);
  assert.equal(verifyDeliveredBalances({ dSTOCK: deltas.dSTOCK }, expected), false);
  assert.equal(verifyDeliveredBalances({}, {}), false);
});
