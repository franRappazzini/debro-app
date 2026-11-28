/** Pure faucet claim-view rules: no RPC, Privy, React or database. */

import assert from "node:assert/strict";
import test from "node:test";
import {
  FAUCET_CLAIM_TRACK_DELAYS_MS, claimTrackDelay, faucetClaimFailureCategory,
  faucetClaimFailureMessageKey, faucetClaimStateFor, faucetClaimView,
} from "../lib/debro-direct/faucet/claim-view.mts";
import { getI18n } from "../lib/i18n/index.mts";

const view = (state: Parameters<typeof faucetClaimView>[0]["state"], busy = false, autoPaused = false) =>
  faucetClaimView({ state, busy, autoPaused });

test("a reserved claim never claims to be confirming and always offers Continue", () => {
  const reserved = view("reserved");
  assert.equal(reserved.tone, "idle");
  assert.equal(reserved.action, "continue", "the only safe action resumes the same reservation");
  assert.equal(reserved.messageKey, "direct.faucet.state.reserved");
  assert.equal(reserved.tracksAutomatically, false, "nothing has been sent, so nothing is polled");
  assert.equal(getI18n().t(reserved.messageKey), "Preparing your demo funds…");
  assert.doesNotMatch(getI18n().t(reserved.messageKey), /Confirming on Solana/u);
});

test("a pending payout is confirming, tracked, and keeps a manual check after the budget", () => {
  const pending = view("pending");
  assert.equal(pending.tone, "busy");
  assert.equal(pending.action, "check", "manual recovery survives an exhausted automatic window");
  assert.equal(pending.tracksAutomatically, true);
  assert.equal(getI18n().t(pending.messageKey), "Confirming on Solana…");

  const paused = view("pending", false, true);
  assert.equal(paused.action, "check");
  assert.equal(paused.messageKey, "direct.faucet.state.pendingPaused");
  assert.equal(paused.longWait, false);
});

test("only a definitive failure may request a new claim", () => {
  assert.equal(view("failed").action, "claim");
  assert.equal(view("ready").action, "claim");
  for (const state of ["loading", "confirmed", "cooldown", "limited", "unauthorized"] as const) {
    assert.notEqual(view(state).action, "claim", `${state} must not offer a new claim`);
  }
  // A transient session-token loss stays recoverable without a page reload.
  assert.equal(view("unauthorized").action, "check");
  assert.equal(view("confirmed").tone, "success");
  assert.equal(view("loading").action, "none");
});

test("an ambiguous transport failure re-reads state instead of risking a payout", () => {
  const error = view("error");
  assert.equal(error.action, "check");
  assert.equal(error.tone, "failure");
  assert.equal(error.tracksAutomatically, false, "only a recorded payout is auto-tracked");
});

test("automatic tracking is bounded, visible-only and backs off", () => {
  assert.equal(claimTrackDelay(0), 2_000, "first read-only check starts after ~2 seconds");
  const delays = FAUCET_CLAIM_TRACK_DELAYS_MS;
  assert.ok(delays.length >= 8 && delays.length <= 12, "bounded number of automatic checks");
  assert.ok(delays.every((delay, index) => index === 0 || delay >= delays[index - 1]!),
    "delays never decrease");
  assert.equal(delays.at(-1), 30_000, "the schedule caps instead of polling forever");
  assert.equal(claimTrackDelay(delays.length), null, "the budget ends");
  assert.equal(claimTrackDelay(-1), null);
  assert.equal(claimTrackDelay(1.5), null);
});

test("server outcomes map to explicit states without inventing a payout", () => {
  assert.equal(faucetClaimStateFor({ state: "reserved" }, "claim"), "reserved");
  assert.equal(faucetClaimStateFor({ state: "pending" }, "status"), "pending");
  assert.equal(faucetClaimStateFor({ state: "absent" }, "status"), "ready");
  assert.equal(faucetClaimStateFor({ state: "absent" }, "resume"), "ready");
  assert.equal(faucetClaimStateFor({ state: "absent" }, "claim"), "error");
  assert.equal(faucetClaimStateFor({ error: "claim-pending" }, "claim"), "pending");
  assert.equal(faucetClaimStateFor({ error: "cooldown" }, "claim"), "cooldown");
  assert.equal(faucetClaimStateFor({ error: "wallet-limit" }, "claim"), "cooldown");
  assert.equal(faucetClaimStateFor({ error: "user-limit" }, "claim"), "limited");
  assert.equal(faucetClaimStateFor({ error: "global-budget" }, "claim"), "limited");
  assert.equal(faucetClaimStateFor({ error: "unauthenticated" }, "claim"), "unauthorized");
  assert.equal(faucetClaimStateFor({ error: "claim-store-unavailable" }, "claim"), "error");
  assert.equal(faucetClaimStateFor({ error: "rpc-failure" }, "claim"), "error");
});

test("closed diagnostics collapse into safe recovery categories only", () => {
  assert.equal(faucetClaimFailureCategory("rpc-timeout"), "network");
  assert.equal(faucetClaimFailureCategory("rpc-rate-limited"), "network");
  assert.equal(faucetClaimFailureCategory("rpc-precheck-failed"), "not-sent");
  assert.equal(faucetClaimFailureCategory("preflight-rejected"), "rejected");
  assert.equal(faucetClaimFailureCategory("send-rejected"), "rejected");
  assert.equal(faucetClaimFailureCategory("blockhash-expired"), "expired");
  assert.equal(faucetClaimFailureCategory("signature-unknown"), "indeterminate");
  assert.equal(faucetClaimFailureCategory(null), "indeterminate");

  const { t } = getI18n();
  for (const category of ["network", "not-sent", "expired", "rejected", "indeterminate"] as const) {
    const key = faucetClaimFailureMessageKey(category);
    const text = t(key);
    assert.ok(text.length > 0);
    assert.doesNotMatch(text, />[0-9]|0x|TypeError|SolanaError|rpcErrorCode/u,
      "no raw error text or codes reach the user");
  }
  assert.match(t(faucetClaimFailureMessageKey("expired")), /No funds moved/u);
});
