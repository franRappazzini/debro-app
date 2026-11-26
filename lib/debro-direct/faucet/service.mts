/**
 * Claim orchestration.
 *
 * `handleFaucetClaim` is the public route handler and stays hard-disabled: it
 * never reads a snapshot, evaluates policy or reserves a claim. The only
 * reservation path is `reserveFaucetClaim`, an internal function with injected
 * dependencies that delegates the atomic decision and insert to the existing
 * `DurableClaimStore.reserve()`. No payout, signing or broadcast path exists.
 */

import { authorizeRecipient, type FaucetAccessResult } from "./access-rules.mts";
import type { DurableClaimStore, ReservationResult } from "./durable-store-core.mts";
import type { FaucetConfigResult } from "./gates.mts";
import type { FaucetInventoryDTO } from "./inventory-rules.mts";
import {
  isValidIdempotencyKey,
  type ClaimDenyReason,
  type ClaimPolicy,
  type ClaimStore,
} from "./policy.mts";
import type { FaucetUnavailableReason } from "./status.mts";

export type ClaimResultCode =
  | FaucetUnavailableReason
  | "unauthenticated" | "invalid-wallet" | "unauthorized-wallet"
  | "invalid-request" | "store-unavailable" | "idempotency-key-conflict" | "cooldown" | "wallet-limit"
  | "user-limit" | "global-budget" | "inventory-exhausted" | "insufficient-distributor-sol"
  | "rpc-failure" | "mint-verification-failed";

export type ClaimResult = { readonly ok: false; readonly code: ClaimResultCode };

export interface ClaimInput {
  readonly token: string | undefined;
  readonly wallet: unknown;
  readonly idempotencyKey: string | undefined;
  readonly now: number;
  readonly config: FaucetConfigResult;
  readonly store: ClaimStore | null;
  readonly access: (token: string | undefined, wallet: unknown) => Promise<FaucetAccessResult>;
  readonly inventory: (wallet: string) => Promise<FaucetInventoryDTO | { readonly error: string }>;
  readonly policy: ClaimPolicy;
}

/** Rejection codes that map to HTTP 503 (unavailable) rather than a claim error. */
export const UNAVAILABLE_CODES: ReadonlySet<string> = new Set([
  "disabled", "owner-approval-missing", "configuration-invalid", "claim-store-unavailable",
  "distribution-not-activated", "rpc-failure", "mint-verification-failed", "unauthenticated",
]);

/**
 * Public claim handler. The route always supplies `store: null`, and even with
 * a store this handler refuses before any reservation. It is not connected to
 * `reserveFaucetClaim`, so no public request can create a claim.
 */
export async function handleFaucetClaim(input: ClaimInput): Promise<ClaimResult> {
  if (!input.config.ok) return { ok: false, code: input.config.reason };
  if (!input.store) return { ok: false, code: "claim-store-unavailable" };
  return { ok: false, code: "distribution-not-activated" };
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

export { authorizeRecipient };
