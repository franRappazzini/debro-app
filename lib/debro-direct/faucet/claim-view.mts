/**
 * Pure presentation rules for tracking one durable faucet claim.
 *
 * The server contract is the only source of truth: `reserved` means a claim
 * exists with no recorded payout attempt, and `pending` means a signed payout
 * is journaled. This module never decides delivery and never starts a payout;
 * it only decides what the user sees and which single action is safe next.
 */

import type { en } from "../../i18n/catalogs/en.mts";
import type { FaucetPayoutDiagnosticCode } from "./payout-diagnostics.mts";

/** Every key below is checked against the English catalog at compile time. */
type FaucetClaimMessageKey = {
  [K in keyof typeof en]: (typeof en)[K] extends string ? K : never;
}[keyof typeof en];

/** Mirrors the states the claim endpoint can report, plus local loading/ready. */
export type FaucetClaimState =
  | "loading" | "ready" | "reserved" | "pending" | "confirmed"
  | "failed" | "cooldown" | "limited" | "unauthorized" | "error";

/**
 * Exactly one meaningful action per state. `continue` resumes the SAME
 * reservation, `check` is a read-only status read, and `claim` may reserve.
 */
export type FaucetClaimAction = "none" | "claim" | "continue" | "check";

export type FaucetClaimTone = "idle" | "busy" | "success" | "failure";

export interface FaucetClaimView {
  readonly tone: FaucetClaimTone;
  readonly messageKey: FaucetClaimMessageKey;
  readonly action: FaucetClaimAction;
  readonly longWait: boolean;
  /** Only a recorded payout attempt is tracked automatically and read-only. */
  readonly tracksAutomatically: boolean;
}

const messageKeys = {
  loading: "direct.faucet.state.loadingClaim",
  ready: "direct.faucet.state.eligible",
  reserved: "direct.faucet.state.reserved",
  pending: "direct.faucet.state.pending",
  confirmed: "direct.faucet.state.success",
  failed: "direct.faucet.state.failed",
  cooldown: "direct.faucet.state.cooldown",
  limited: "direct.faucet.state.limited",
  unauthorized: "direct.faucet.state.unauthorized",
  error: "direct.faucet.state.error",
} as const satisfies Readonly<Record<FaucetClaimState, FaucetClaimMessageKey>>;

/**
 * Bounded, increasing read-only schedule. The first check runs after ~2s so a
 * payout that lands immediately is noticed quickly; later checks back off to a
 * 30s cap so a slow finalization is never polled indefinitely.
 */
export const FAUCET_CLAIM_TRACK_DELAYS_MS = [
  2_000, 3_000, 5_000, 8_000, 13_000, 21_000, 30_000, 30_000, 30_000, 30_000,
] as const;

/** Delay before automatic check number `attempt` (0-based), or null when spent. */
export function claimTrackDelay(attempt: number): number | null {
  if (!Number.isInteger(attempt) || attempt < 0) return null;
  return FAUCET_CLAIM_TRACK_DELAYS_MS[attempt] ?? null;
}

/**
 * A reserved claim never becomes "Confirming on Solana": nothing has been sent.
 * A pending claim is always confirming and keeps a manual status action even
 * after the automatic budget is spent, so the UI cannot stall without a way
 * forward. A definitive failure is the only state that may request a new claim.
 */
export function faucetClaimView(input: {
  readonly state: FaucetClaimState;
  readonly busy: boolean;
  readonly autoPaused: boolean;
}): FaucetClaimView {
  const { state, autoPaused } = input;
  switch (state) {
    case "loading":
      return { tone: "idle", messageKey: messageKeys.loading, action: "none", longWait: false, tracksAutomatically: false };
    case "ready":
      return { tone: "idle", messageKey: messageKeys.ready, action: "claim", longWait: false, tracksAutomatically: false };
    case "reserved":
      // Preparation can fail transiently (Devnet RPC). The reservation is durable
      // and is resumed by identity, never re-reserved.
      return { tone: "idle", messageKey: messageKeys.reserved, action: "continue", longWait: false, tracksAutomatically: false };
    case "pending":
      return {
        tone: "busy",
        messageKey: autoPaused ? "direct.faucet.state.pendingPaused" : messageKeys.pending,
        action: "check",
        longWait: !autoPaused,
        tracksAutomatically: true,
      };
    case "confirmed":
      return { tone: "success", messageKey: messageKeys.confirmed, action: "none", longWait: false, tracksAutomatically: false };
    case "failed":
      return { tone: "failure", messageKey: messageKeys.failed, action: "claim", longWait: false, tracksAutomatically: false };
    case "cooldown":
    case "limited":
      return { tone: "idle", messageKey: messageKeys[state], action: "none", longWait: false, tracksAutomatically: false };
    case "unauthorized":
      // A missing session token can be transient. Re-reading is read-only and
      // lets the user recover without a page reload; it cannot reserve funds.
      return { tone: "idle", messageKey: messageKeys.unauthorized, action: "check", longWait: false, tracksAutomatically: false };
    case "error":
      // A transport failure is ambiguous: re-read the durable state instead of
      // risking a second payout from a request whose outcome is unknown.
      return { tone: "failure", messageKey: messageKeys.error, action: "check", longWait: false, tracksAutomatically: false };
  }
}

export type FaucetClaimFailureCategory = "network" | "not-sent" | "expired" | "rejected" | "indeterminate";

export type FaucetClaimMode = "claim" | "resume" | "status";

/**
 * Map the closed server contract to a UI state. An `absent` reservation is only
 * a failure when this request asked to create one; otherwise it means ready.
 * An unrecognized error never authorizes a new payout on its own.
 */
export function faucetClaimStateFor(
  body: { readonly state?: string; readonly error?: string },
  mode: FaucetClaimMode,
): FaucetClaimState {
  switch (body.state) {
    case "absent": return mode === "claim" ? "error" : "ready";
    case "reserved":
    case "pending":
    case "confirmed":
    case "failed": return body.state;
  }
  switch (body.error) {
    case "claim-pending": return "pending";
    case "cooldown":
    case "wallet-limit": return "cooldown";
    case "user-limit":
    case "global-budget": return "limited";
    case "unauthenticated":
    case "unauthorized-wallet": return "unauthorized";
    // A store or transport failure leaves the durable outcome unknown, so the
    // next safe action is a read-only status check rather than a new claim.
    default: return "error";
  }
}

/**
 * Collapse the closed server diagnostic into one safe, user-visible category.
 * The raw code is never shown and no RPC text is ever inferred from it.
 */
export function faucetClaimFailureCategory(
  code: FaucetPayoutDiagnosticCode | null | undefined,
): FaucetClaimFailureCategory {
  switch (code) {
    case "rpc-timeout":
    case "rpc-rate-limited":
    case "rpc-error":
      return "network";
    case "rpc-precheck-failed":
    case "context-slot-rejected":
      return "not-sent";
    case "preflight-rejected":
    case "send-rejected":
      return "rejected";
    case "blockhash-expired":
      return "expired";
    case "signature-unknown":
    case "unknown-outcome":
    default:
      return "indeterminate";
  }
}

const failureCategoryKeys = {
  network: "direct.faucet.diagnostic.network",
  "not-sent": "direct.faucet.diagnostic.notSent",
  expired: "direct.faucet.diagnostic.expired",
  rejected: "direct.faucet.diagnostic.rejected",
  indeterminate: "direct.faucet.diagnostic.indeterminate",
} as const satisfies Readonly<Record<FaucetClaimFailureCategory, FaucetClaimMessageKey>>;

export function faucetClaimFailureMessageKey(category: FaucetClaimFailureCategory): FaucetClaimMessageKey {
  return failureCategoryKeys[category];
}
