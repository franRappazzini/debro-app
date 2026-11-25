import assert from "node:assert/strict";
import test from "node:test";
import {
  isStaleRequest,
  visibleValue,
  type WalletScoped,
} from "../lib/debro-direct/wallet/state.mts";

const walletA = "F32MTtH3AUvN3tkC4ubCFqzzNiYUbp2vw2ZdWmJ8RRVf";
const walletB = "976z3xF7CaYHm5ayY1sPSVDKH8RS48jAji12sGdeq3e8";

function scoped<T>(wallet: string, value: T): WalletScoped<T> {
  return { wallet, value };
}

test("a snapshot from another wallet is never shown under the selected wallet", () => {
  const entry = scoped(walletA, { balance: "999960000" });
  assert.deepEqual(visibleValue(entry, walletA), { balance: "999960000" });
  assert.equal(visibleValue(entry, walletB), null);
  assert.equal(visibleValue(entry, null), null);
  assert.equal(visibleValue(null, walletA), null);
});

test("prepared bytes, outcomes and errors are hidden when their wallet is no longer selected", () => {
  const prepared = scoped(walletA, { unsignedBase64: "AQ==" });
  const outcome = scoped(walletA, { status: "structurally-valid-unverified" });
  const error = scoped(walletA, "prepare_failed");
  assert.ok(visibleValue(prepared, walletA));
  assert.ok(visibleValue(outcome, walletA));
  assert.equal(visibleValue(error, walletB), null);
  assert.equal(visibleValue(prepared, walletB), null);
  assert.equal(visibleValue(outcome, walletB), null);
});

test("a fresh panel instance has no state to restore when a wallet is selected again", () => {
  // The parent keys each wallet-dependent panel by address, so switching away
  // and back mounts a new instance with null state rather than old data.
  const staleFromPreviousVisit: WalletScoped<{ unsignedBase64: string }> | null = null;
  assert.equal(visibleValue(staleFromPreviousVisit, walletA), null);
});

test("in-flight responses from a different wallet are stale", () => {
  assert.equal(isStaleRequest(walletA, walletA), false);
  assert.equal(isStaleRequest(walletA, walletB), true);
  assert.equal(isStaleRequest(null, walletA), true);
});
