import { test } from "node:test";
import assert from "node:assert/strict";
import type { Slot } from "@solana/kit";
import {
  allowsDevelopmentOperation, developmentBalanceFloor, developmentHandoverSlot,
  type DevelopmentWalletHandover,
} from "../lib/transactions/development-wallet-handover.mts";

const drained = {
  intakeStopped: true, dispatchStopped: true, signingWindowsClosed: true,
  outstandingAttempts: "resolved", finalizedSlot: "9007199254741001",
} satisfies DevelopmentWalletHandover;

test("wallet overlap remains held while any old signing or dispatch path is open", () => {
  for (const [state, evidence] of [
    ["old immutable alias accepting reviews", { ...drained, intakeStopped: false }],
    ["old dispatch or another session still submitting", { ...drained, dispatchStopped: false }],
    ["unsigned approval can still be signed", { ...drained, signingWindowsClosed: false }],
    ["submission awaiting finality", { ...drained, outstandingAttempts: "unresolved" }],
    ["429, timeout or absence still inconclusive", { ...drained, outstandingAttempts: "unresolved" }],
    ["no canonical finalized slot", { ...drained, finalizedSlot: "0" }],
    ["slot overflow", { ...drained, finalizedSlot: "18446744073709551616" }],
  ] as const) assert.equal(developmentHandoverSlot(evidence), null, state);
});

test("exclusive handover carries the exact slot floor into the existing wallet evidence check", () => {
  const floor = developmentHandoverSlot(drained);
  assert.ok(floor);
  assert.equal(developmentBalanceFloor(floor, null), BigInt(drained.finalizedSlot));
  assert.equal(developmentBalanceFloor(floor, BigInt(9) as Slot), floor);
  assert.equal(developmentBalanceFloor(floor, BigInt("9007199254741002") as Slot), BigInt("9007199254741002"));
});

test("recovery permits scoped discovery and reconciliation while blocking new dispatch", () => {
  for (const action of ["current", "status"]) assert.equal(allowsDevelopmentOperation("recovery", action), true);
  for (const action of ["review", "approve", "sign", "submit", "dismiss", "decline", "signing-diagnostic", undefined]) {
    assert.equal(allowsDevelopmentOperation("recovery", action), false);
  }
  assert.equal(allowsDevelopmentOperation("intake", "submit"), true);
  assert.equal(allowsDevelopmentOperation("intake", "unknown"), false);
});
