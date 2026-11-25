/**
 * Claim pipeline with explicit activation gates. Every path terminates before
 * transaction construction, signing or submission in this milestone: there is
 * no payout implementation to enable accidentally.
 */

import { authorizeRecipient, type FaucetAccessResult } from "./access-rules.mts";
import type { FaucetConfigResult } from "./gates.mts";
import type { FaucetInventoryDTO } from "./inventory-rules.mts";
import { evaluateClaim, type ClaimRecord, type ClaimStore } from "./policy.mts";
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
  readonly policy: Parameters<typeof evaluateClaim>[2];
}

/** Rejection codes that map to HTTP 503 (unavailable) rather than a claim error. */
export const UNAVAILABLE_CODES: ReadonlySet<string> = new Set([
  "disabled", "owner-approval-missing", "configuration-invalid", "claim-store-unavailable",
  "distribution-not-activated", "rpc-failure", "mint-verification-failed", "unauthenticated",
]);

export async function handleFaucetClaim(input: ClaimInput): Promise<ClaimResult> {
  if (!input.config.ok) return { ok: false, code: input.config.reason };
  const access = await input.access(input.token, input.wallet);
  if (!access.ok) return { ok: false, code: access.reason ?? "unauthenticated" };
  if (!input.store) return { ok: false, code: "claim-store-unavailable" };

  const records: readonly ClaimRecord[] = await input.store.list();
  const decision = evaluateClaim({
    wallet: access.wallet!, userId: access.userId!,
    idempotencyKey: input.idempotencyKey ?? "", now: input.now,
  }, records, input.policy);
  if (decision.kind === "deny") return { ok: false, code: decision.reason };

  const snapshot = await input.inventory(access.wallet!);
  if ("error" in snapshot) return { ok: false, code: "rpc-failure" };
  if (!snapshot.mintsVerified) return { ok: false, code: "mint-verification-failed" };
  if (!snapshot.inventorySufficient) return { ok: false, code: "inventory-exhausted" };
  if (!snapshot.solSufficient) return { ok: false, code: "insufficient-distributor-sol" };

  // Activation gate: no key, instruction, send, simulation or confirmation path
  // exists. A claim is never reported as delivered in this milestone.
  return { ok: false, code: "distribution-not-activated" };
}

export { authorizeRecipient };
