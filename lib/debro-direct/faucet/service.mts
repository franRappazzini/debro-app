import { authorizeRecipient, type FaucetAccessResult } from "./access-rules.mts";
import type { DurableClaimStore, PreparedPayout, ReservationResult } from "./durable-store-core.mts";
import type { FaucetConfigResult } from "./gates.mts";
import type { FaucetInventoryDTO } from "./inventory-rules.mts";
import type { FaucetPayoutDiagnosticCode } from "./payout-diagnostics.mts";
import {
  isValidIdempotencyKey,
  type ClaimDenyReason,
  type ClaimRecord,
} from "./policy.mts";
import type { FaucetUnavailableReason } from "./status.mts";

export type ClaimResultCode =
  | FaucetUnavailableReason | ClaimDenyReason
  | "unauthenticated" | "invalid-wallet" | "unauthorized-wallet"
  | "inventory-exhausted" | "insufficient-distributor-sol" | "rpc-failure" | "mint-verification-failed";

export type ClaimResult =
  | { readonly ok: false; readonly code: ClaimResultCode }
  | {
    readonly ok: true;
    readonly state: "absent" | "reserved" | "pending" | "confirmed" | "failed";
    /** Closed, non-sensitive operator code for an unresolved payout. */
    readonly diagnostic?: FaucetPayoutDiagnosticCode;
  };

export interface ClaimExecution {
  prepare(recipient: string): Promise<{
    readonly identity: PreparedPayout;
    submit(journaled: PreparedPayout): Promise<{
      readonly outcome: "submitted" | "uncertain";
      readonly diagnostic: FaucetPayoutDiagnosticCode | null;
    }>;
  } | null>;
  reconcile(recipient: string, attempt: PreparedPayout): Promise<{
    readonly verdict: "delivered" | "failed" | "uncertain";
    readonly diagnostic: FaucetPayoutDiagnosticCode | null;
  }>;
}

export interface ClaimInput extends ReservationInput {
  readonly mode: "claim" | "resume" | "status";
  readonly execution: ClaimExecution | null;
}

export type ReservationUnavailableReason =
  | FaucetUnavailableReason
  | "unauthenticated" | "invalid-wallet" | "unauthorized-wallet" | "rpc-failure"
  | "mint-verification-failed" | "inventory-exhausted" | "insufficient-distributor-sol";

/**
 * Safe internal outcome. `reserved` and `replay` are pending ledger decisions
 * only: `distributed: false` prevents them from being read as a token payout.
 * No wallet, Privy id, SQL error or connection detail is ever returned.
 */
export type FaucetReservationResult =
  | { readonly kind: "reserved"; readonly idempotencyKey: string; readonly distributed: false }
  | { readonly kind: "replay"; readonly idempotencyKey: string; readonly distributed: false }
  | { readonly kind: "denied"; readonly reason: ClaimDenyReason }
  | { readonly kind: "unavailable"; readonly reason: ReservationUnavailableReason };

export interface ReservationInput {
  readonly token: string | undefined;
  readonly wallet: unknown;
  readonly idempotencyKey: string | undefined;
  readonly config: FaucetConfigResult;
  readonly store: DurableClaimStore | null;
  readonly access: (token: string | undefined, wallet: unknown) => Promise<FaucetAccessResult>;
  readonly inventory: (wallet: string) => Promise<FaucetInventoryDTO | { readonly error: string }>;
  /** Server clock injection for deterministic tests; never caller-supplied time. */
  readonly now?: () => number;
}

function unavailable(reason: ReservationUnavailableReason): FaucetReservationResult {
  return { kind: "unavailable", reason };
}

function denied(reason: ClaimDenyReason): FaucetReservationResult {
  return { kind: "denied", reason };
}

/**
 * Internal-only atomic reservation sequence. Every check that can fail closes
 * before the single `store.reserve()` call; that call owns the transaction,
 * policy decision and pending insert. No alternative reservation path exists.
 */
export async function reserveFaucetClaim(input: ReservationInput): Promise<FaucetReservationResult> {
  if (!input.config.ok) return unavailable(input.config.reason);
  if (!input.store) return unavailable("claim-store-unavailable");

  const access = await input.access(input.token, input.wallet);
  if (!access.ok) return unavailable(access.reason ?? "unauthenticated");

  const snapshot = await input.inventory(access.wallet!);
  if ("error" in snapshot) return unavailable("rpc-failure");
  if (!snapshot.mintsVerified) return unavailable("mint-verification-failed");
  if (!snapshot.inventorySufficient) return unavailable("inventory-exhausted");
  if (!snapshot.solSufficient) return unavailable("insufficient-distributor-sol");

  if (!isValidIdempotencyKey(input.idempotencyKey)) return denied("invalid-request");

  let result: ReservationResult;
  try {
    result = await input.store.reserve({
      wallet: access.wallet!,
      userId: access.userId!,
      idempotencyKey: input.idempotencyKey,
      now: (input.now ?? Date.now)(),
    });
  } catch {
    // Transaction failures roll back in the store. Do not expose SQL details.
    return unavailable("claim-store-unavailable");
  }

  switch (result.kind) {
    case "reserved":
    case "replay":
      return {
        kind: result.kind,
        idempotencyKey: result.record.idempotencyKey,
        distributed: false,
      };
    case "denied":
      return denied(result.reason);
  }
}

function outcome(
  state: Extract<ClaimResult, { ok: true }>["state"],
  diagnostic: FaucetPayoutDiagnosticCode | null = null,
): ClaimResult {
  return { ok: true, state, ...(diagnostic === null ? {} : { diagnostic }) };
}

function reject(code: ClaimResultCode): ClaimResult {
  return { ok: false, code };
}

/** Only the writer that won the durable CAS may send. Every other caller
 * (including after restart) observes or reconciles the exact recorded attempt. */
export async function handleFaucetClaim(input: ClaimInput): Promise<ClaimResult> {
  if (!input.config.ok) return reject(input.config.reason);
  const { store, execution, idempotencyKey: key } = input;
  if (!execution) return reject("distribution-not-activated");
  if (!store) return reject("claim-store-unavailable");
  if ((input.mode === "claim" || key !== undefined) && !isValidIdempotencyKey(key)) {
    return reject("invalid-request");
  }

  try {
    const access = await input.access(input.token, input.wallet);
    if (!access.ok || !access.wallet || !access.userId) {
      return reject(access.reason ?? "unauthenticated");
    }
    const { wallet, userId } = access;
    let claim = key === undefined ? null : await store.find(key);
    if (claim && (claim.wallet !== wallet || claim.userId !== userId)) {
      return reject("idempotency-key-conflict");
    }
    if (input.mode !== "claim" || !claim) {
      const active = await store.findRecoverableClaim(wallet, userId);
      if (active && (active.wallet !== wallet || active.userId !== userId)) {
        return reject("claim-store-unavailable");
      }
      if (input.mode === "resume" && !active) return outcome("absent");
      if (active) {
        // A new claim key must not take over an existing reservation. Recovery
        // explicitly uses its stored identity and cannot create a claim.
        return await progressClaim(store, execution, active, input.mode === "claim" ? "status" : input.mode);
      }
    }
    if (!claim && input.mode === "claim") {
      const result = await reserveFaucetClaim({ ...input, access: async () => access });
      if (result.kind === "denied" || result.kind === "unavailable") return reject(result.reason);
      claim = await store.find(result.idempotencyKey);
      if (!claim || claim.wallet !== wallet || claim.userId !== userId) {
        return reject("claim-store-unavailable");
      }
    }
    if (!claim) return outcome("absent");
    return await progressClaim(store, execution, claim, input.mode);
  } catch {
    return reject("claim-store-unavailable");
  }
}

async function progressClaim(
  store: DurableClaimStore, execution: ClaimExecution, claim: ClaimRecord, mode: ClaimInput["mode"],
): Promise<ClaimResult> {
  const { idempotencyKey: key, wallet } = claim;
  const attempt = await store.findPayout(key);
  if (attempt) {
    if (attempt.state === "confirmed" || attempt.state === "failed") return outcome(attempt.state);
    const reconciliation = await execution.reconcile(wallet, attempt);
    if (reconciliation.verdict === "uncertain") return outcome("pending", reconciliation.diagnostic);
    const final = reconciliation.verdict === "delivered" ? "confirmed" : "failed";
    await store.finishPayout(key, attempt.signature, final);
    const recorded = await store.findPayout(key);
    return outcome(recorded?.state === "confirmed" || recorded?.state === "failed" ? recorded.state : "pending");
  }
  if (claim.status === "failed") return outcome("failed");
  // Legacy records have no transaction-level evidence. An existing signature
  // is a reason to hold the claim for operator review.
  if (claim.signature !== null || claim.status !== "pending") return outcome("pending");
  if (await store.expireUnpreparedPayout(key)) return outcome("failed");
  if (mode === "status") return outcome("reserved");

  const prepared = await execution.prepare(wallet);
  if (!prepared) return outcome("reserved");
  if (!await store.preparePayout(key, prepared.identity)) return outcome("pending");

  // The caller can safely reconcile on its next status request if send times
  // out, the process exits, or the advisory submitted update fails.
  try {
    const submission = await prepared.submit(prepared.identity);
    if (submission.outcome === "submitted") {
      await store.markPayoutSubmitted(key, prepared.identity.signature);
    }
    return outcome("pending", submission.diagnostic);
  } catch {
    return outcome("pending");
  }
}

export { authorizeRecipient };
