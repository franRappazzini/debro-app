/**
 * Pure claim policy. A real deployment must persist records in a durable store
 * with an atomic unique idempotency key; an in-process map is only ever used by
 * tests and is not an acceptable serverless implementation.
 */

export interface ClaimRequest {
  readonly wallet: string;
  readonly userId: string;
  readonly idempotencyKey: string;
  readonly now: number;
}

export interface ClaimRecord {
  readonly idempotencyKey: string;
  readonly wallet: string;
  readonly userId: string;
  readonly createdAt: number;
  readonly status: "pending" | "confirmed" | "failed";
  readonly signature: string | null;
}

export interface ClaimPolicy {
  readonly cooldownMs: number;
  readonly maxPerWalletPerDay: number;
  readonly maxPerUserPerDay: number;
  readonly globalMaxClaims: number;
}

/**
 * Lifetime global budget: 1,000 claims = 2,000 dSTOCK and 20,000 dUSDC at the
 * fixed per-claim amounts. The Human Owner reported a distributor inventory of
 * 4,000 dSTOCK and 40,000 dUSDC (2,000 full claims), so this budget reserves
 * 50% of that owner-reported inventory as a holdback. Those balances were not
 * independently verified on chain by the application. All non-failed claims
 * count toward the lifetime budget; there is no reset, rolling window or
 * automatic replenishment. Owner approval may lower, never bypass, these caps.
 */
export const DEFAULT_CLAIM_POLICY: ClaimPolicy = {
  cooldownMs: 24 * 60 * 60 * 1000,
  maxPerWalletPerDay: 1,
  maxPerUserPerDay: 3,
  globalMaxClaims: 1000,
};

export type ClaimDenyReason =
  | "invalid-request"
  | "idempotency-key-conflict"
  | "cooldown"
  | "wallet-limit"
  | "user-limit"
  | "global-budget"
  | "claim-pending"
  | "store-unavailable";

export type ClaimDecision =
  | { readonly kind: "allow" }
  | { readonly kind: "replay"; readonly record: ClaimRecord }
  | { readonly kind: "deny"; readonly reason: ClaimDenyReason };

export const CLAIM_WINDOW_MS = 24 * 60 * 60 * 1000;
const keyPattern = /^[A-Za-z0-9_-]{16,64}$/u;

/** Single source of truth for the key syntax used by policy and orchestration. */
export function isValidIdempotencyKey(value: unknown): value is string {
  return typeof value === "string" && keyPattern.test(value);
}

export function isValidClaimRequest(request: ClaimRequest): boolean {
  return typeof request.wallet === "string" && request.wallet.length > 0 &&
    typeof request.userId === "string" && request.userId.length > 0 &&
    isValidIdempotencyKey(request.idempotencyKey) && Number.isFinite(request.now);
}

/** Journal evidence used to count a claim without changing its replay record. */
export interface ClaimQuotaState {
  readonly unresolved: boolean;
  readonly confirmedAt: number | null;
}

/**
 * Decide against a consistent snapshot. Callers must obtain the snapshot and
 * insert the pending record atomically (unique key) before any payout; two
 * concurrent requests with one key must produce exactly one pending record.
 */
export function evaluateClaim(
  request: ClaimRequest,
  records: readonly ClaimRecord[],
  policy: ClaimPolicy,
  quotaState?: Readonly<Record<string, ClaimQuotaState>>,
): ClaimDecision {
  if (!isValidClaimRequest(request)) return { kind: "deny", reason: "invalid-request" };

  const replay = records.find((record) => record.idempotencyKey === request.idempotencyKey);
  if (replay) {
    return replay.wallet === request.wallet && replay.userId === request.userId
      ? { kind: "replay", record: replay }
      : { kind: "deny", reason: "idempotency-key-conflict" };
  }

  function evidence(record: ClaimRecord): ClaimQuotaState | undefined {
    return quotaState?.[record.idempotencyKey];
  }

  if (records.some((record) => record.wallet === request.wallet && evidence(record)?.unresolved)) {
    return { kind: "deny", reason: "claim-pending" };
  }

  function quotaAge(record: ClaimRecord): number {
    const confirmedAt = evidence(record)?.confirmedAt;
    return confirmedAt == null ? request.now - record.createdAt : Math.max(0, request.now - confirmedAt);
  }

  const recent = records.filter((record) => {
    if (record.status === "failed") return false;
    if (evidence(record)?.unresolved) return true;
    const age = quotaAge(record);
    return age >= 0 && age < CLAIM_WINDOW_MS;
  });
  const walletRecent = recent.filter((record) => record.wallet === request.wallet);
  if (walletRecent.some((record) => quotaAge(record) < policy.cooldownMs)) {
    return { kind: "deny", reason: "cooldown" };
  }
  if (walletRecent.length >= policy.maxPerWalletPerDay) return { kind: "deny", reason: "wallet-limit" };
  if (recent.filter((record) => record.userId === request.userId).length >= policy.maxPerUserPerDay) {
    return { kind: "deny", reason: "user-limit" };
  }
  if (records.filter((record) => record.status !== "failed").length >= policy.globalMaxClaims) {
    return { kind: "deny", reason: "global-budget" };
  }
  return { kind: "allow" };
}

/** An atomic store must refuse a duplicate key rather than overwrite a claim. */
export interface ClaimStore {
  list(): Promise<readonly ClaimRecord[]>;
  insertIfAbsent(record: ClaimRecord): Promise<ClaimRecord | null>;
  update(record: ClaimRecord): Promise<void>;
}

/** Test-only store: proves replay semantics without implying serverless durability. */
export function createTestClaimStore(): ClaimStore {
  const records = new Map<string, ClaimRecord>();
  return {
    async list() { return [...records.values()]; },
    async insertIfAbsent(record) {
      if (records.has(record.idempotencyKey)) return null;
      records.set(record.idempotencyKey, record);
      return record;
    },
    async update(record) {
      if (!records.has(record.idempotencyKey)) throw new Error("unknown claim");
      records.set(record.idempotencyKey, record);
    },
  };
}
