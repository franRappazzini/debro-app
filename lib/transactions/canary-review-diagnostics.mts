const codes = [
  "runtime_unavailable", "authentication_required", "authentication_failed", "wallet_selection_mismatch",
  "wallet_association_unavailable", "wallet_not_associated", "session_changed", "session_expired",
  "review_rate_limited", "review_busy", "orders_disabled", "invalid_order_input", "native_funds_required", "insufficient_balance",
  "jupiter_wallet_requirement", "jupiter_route_build_unavailable",
  "balance_network", "balance_accounts", "balance_stale", "mint_evidence", "mint_scale_changed",
  "db_balance_slot", "db_balance_holds", "db_review_lookup", "db_review_save", "db_review_recovery",
  "review_expired", "review_idempotency_conflict", "review_terms_mismatch",
  "jupiter_missing_credentials", "jupiter_timeout", "jupiter_rate_limited", "jupiter_local_admission", "jupiter_coordination_failure", "jupiter_provider_failure",
  "jupiter_no_route", "jupiter_quote_unavailable", "jupiter_duplicate_packet", "jupiter_malformed_response", "jupiter_http_rejection", "jupiter_order_unavailable",
  "jupiter_router_mismatch", "jupiter_invalid_request_id", "jupiter_missing_transaction",
  "inspection_failed", "provider_expiry_missing", "order_expired", "simulation_profile",
  "simulation_rpc_error", "simulation_evidence", "policy_price_impact_invalid",
  "policy_slippage", "policy_minimum_output", "policy_reservation",
  "order_presentation", "unexpected_review_failure",
  "valuation_reference_unavailable",
] as const;

type Code = typeof codes[number];
const phases = new Set([
  "blockhash-and-order-lifetime", "instruction-policy", "lookup-resolution", "mainnet-genesis", "mint-evidence",
  "order-metadata", "signer-policy", "simulation", "simulation-effects", "simulation-packet", "simulation-pre-accounts",
  "simulation-profile", "simulation-rpc", "token-account-evidence",
  "wire-decoding", "wire-resolution",
]);
const reasons = new Set([
  "AccountNotFound", "BlockhashNotFound", "InsufficientFunds", "InsufficientFundsForFee", "InvalidArgument",
  "deactivating-lookup-table", "dflow", "duplicate-compute-budget-instruction", "expired-order",
  "expired-order-blockhash", "expired-provider-order", "fee-compute-price-mismatch", "fee-payer-mismatch",
  "incomplete-lookup-tables", "incomplete-token-accounts", "inspection-evidence-unavailable",
  "instruction-error", "insufficient-xstock-output", "invalid-account-snapshot", "invalid-amount",
  "invalid-expiry", "invalid-field", "invalid-minimum-output", "invalid-gasless", "invalid-instruction-index", "invalid-integer", "invalid-lookup-account",
  "invalid-lookup-data", "invalid-lookup-meta", "invalid-lookup-references", "invalid-lookup-table",
  "invalid-native-lamport-balances", "invalid-native-token-balances", "invalid-order-transaction",
  "invalid-payer-metadata", "invalid-request-id", "invalid-rpc-integer", "invalid-signature-slots",
  "invalid-token-account-evidence", "invalid-token-extension", "invalid-transaction-accounts",
  "invalid-transaction-encoding", "invalid-transaction-message", "invalid-transaction-signature",
  "invalid-transaction-size", "jupiterz", "lamport-snapshot-mismatch", "metis", "missing-gasless-metadata",
  "missing-native-lamport-balances", "missing-native-token-balances", "missing-simulation-compute-evidence",
  "missing-simulation-outcome", "missing-taker-slot", "missing-token-account-evidence", "okx",
  "order-fee-mint-mismatch", "order-intent-mismatch", "order-threshold-mismatch", "profile-ata-layout",
  "profile-instructions", "profile-lookup-tables", "profile-maker-token-accounts",
  "profile-missing-fee-metadata", "profile-occupied-signature-slot", "profile-rent-sponsor",
  "profile-router-or-sponsor", "profile-signer-layout", "profile-taker-rent-payer", "profile-token-pair",
  "packet-changed-or-signed", "rpc-or-evidence-unavailable", "runtime-error", "simulation-loaded-address-mismatch",
  "stale-before-simulation", "stale-mint-evidence", "stale-or-replaced-simulation", "stale-order-evidence",
  "stale-order-observation", "stale-simulation-evidence", "token-post-snapshot-mismatch",
  "token-pre-snapshot-mismatch", "too-many-token-accounts", "unexpected-ata-create",
  "unexpected-ata-creation-cpi", "unexpected-ata-rent", "unexpected-blockhash",
  "unexpected-existing-output-ata", "unexpected-existing-taker-signature", "unexpected-lamport-effects",
  "unexpected-native-sol-transfer", "unexpected-native-output-cpi", "unexpected-native-token-backing", "unexpected-temporary-account", "unexpected-network-fee", "unexpected-rfq-accounts", "unexpected-rfq-fill",
  "unexpected-rfq-fill-terms", "unexpected-signer-account-state", "unexpected-taker-input-balance",
  "unexpected-taker-sol-change", "unexpected-taker-token-account", "unexpected-token-amount",
  "unexpected-token-authority-change", "unexpected-token-authority-or-state",
  "unexpected-token-balance-accounts", "unexpected-token-layout", "unexpected-token-owner-or-mint", "unexpected-token-program",
  "unexpected-token-state-change", "unexpected-token-transfer", "unexpected-transfer-alongside-rfq",
  "unexpected-transfer-shape", "unexpected-usdc-debit", "unexpected-writable-accounts",
  "unexpected-xstock-credit", "unresolved-lookup-index", "unreviewed-simulation-profile", "unverified-reported-rent", "unverified-investment-token-snapshot",
  "unsupported-additional-signer-or-rent-payer", "unsupported-compute-limit", "unsupported-cpi-groups", "unsupported-cpi-instruction",
  "unsupported-integrator-configuration", "unsupported-market-maker-payer", "unsupported-mint-transfer-state",
  "unsupported-router", "unsupported-sponsorship", "unsupported-token-extension",
  "unsupported-transaction-version", "missing-provider-expiry", "incomplete-maker-account-evidence",
  "unsupported-maker-account-extension", "rfq-trailing-fee-rate-differs", "unverified-router-program",
  "unverified-swap-data-and-cpi", "unsupported-program-or-instruction", "priority-fee-not-independently-derived",
  "output-account-creation-unverified", "complete-route-effects-unverified", "unsupported-taker-account-extension",
  "missing-account-snapshots", "insufficient-input-account-evidence", "expected-taker-atas-not-writable",
  "unexpected-ata-allocation", "unexpected-rfq-transfer-cpi",
  "unverified-managed-entrypoint", "invalid-managed-route-data", "unverified-managed-swap-bounds",
  "unexpected-managed-route-accounts", "unexpected-managed-instruction", "unverified-priority-fee-or-tip",
  "unverified-wallet-cpi", "unexpected-wallet-cpi", "unexpected-managed-platform-fee", "unexpected-managed-fee-account",
  "unexpected-managed-swap-effects", "unverified-managed-fee-mint",
  "unverified-writable-account-scope", "insufficient-sponsor-balance", "managed-simulation-error",
  "unverified-managed-native-output", "missing-managed-blockheight",
  "managed-exact-input-unestablished", "managed-okx-commission-unverified",
]);

const numericLimits = {
  httpStatus: [100, 599],
  providerErrorCode: [-2_147_483_648, 2_147_483_647],
  transactionVersion: [0, 255],
  signerCount: [0, 64],
  takerSignerIndex: [0, 63],
  lookupTableCount: [0, 64],
  gasless: [0, 1],
  takerFeePayer: [0, 1],
  takerRentPayer: [0, 1],
  makerFeePayer: [0, 1],
  takerPriorityPayer: [0, 1],
  signatureFeeLamports: [0, Number.MAX_SAFE_INTEGER],
  priorityFeeLamports: [0, Number.MAX_SAFE_INTEGER],
  reportedRentLamports: [0, Number.MAX_SAFE_INTEGER],
  slippageBps: [0, 10_000],
  tradingFeeBps: [0, 10_000],
  priceImpactBps: [0, Number.MAX_SAFE_INTEGER],
  actual: [0, Number.MAX_SAFE_INTEGER],
  limit: [0, Number.MAX_SAFE_INTEGER],
  instructionIndex: [0, 255],
  programErrorCode: [0, 4_294_967_295],
  insufficientLamports: [0, 1],
} as const;

type NumericField = keyof typeof numericLimits;
/** Observed/allowed amounts may exceed the safe JS integer range, so exact decimal strings are kept. */
const exactFields = new Set<NumericField>(["actual", "limit"]);
export type CanaryReviewDiagnostic = {
  code: Code;
  phase?: string;
  reason?: string;
  profileReason?: string;
  metadata?: Partial<Record<NumericField, number | string>>;
};

/**
 * Represent a u64 amount exactly: a number while it is a safe integer, otherwise
 * its canonical decimal string. Sanitization still validates the closed field set.
 */
export function exactDiagnosticAmount(value: bigint | number | string): number | string {
  const amount = BigInt(value);
  return amount <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(amount) : String(amount);
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

/** Project both log and browser diagnostics onto the same closed set of fields. */
export function readCanaryReviewDiagnostic(value: unknown): CanaryReviewDiagnostic | undefined {
  const row = record(value);
  const code = codes.find(candidate => candidate === row?.code);
  if (!row || !code) return undefined;
  const result: CanaryReviewDiagnostic = { code };
  if (typeof row.phase === "string" && phases.has(row.phase)) result.phase = row.phase;
  if (typeof row.reason === "string" && reasons.has(row.reason)) result.reason = row.reason;
  if (typeof row.profileReason === "string" && reasons.has(row.profileReason)) result.profileReason = row.profileReason;
  const raw = record(row.metadata);
  if (raw) {
    const metadata: NonNullable<CanaryReviewDiagnostic["metadata"]> = {};
    for (const field of Object.keys(numericLimits) as NumericField[]) {
      const value = raw[field];
      const [min, max] = numericLimits[field];
      if (typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max) metadata[field] = value;
      else if (exactFields.has(field) && typeof value === "string" && /^(0|[1-9][0-9]{0,19})$/u.test(value) &&
        BigInt(value) <= BigInt("18446744073709551615")) metadata[field] = value;
    }
    if (Object.keys(metadata).length) result.metadata = metadata;
  }
  return result;
}

/** Sanitized route attempts are safe to return to the authenticated review. */
export type CanaryReviewAttempt = {
  router: string | null;
  stage: string;
  result: string;
  route: readonly { label: string; bps: number | null }[];
  requestedSlippageBps: number | null;
  returnedSlippageBps: number | null;
  budgetUsed?: number;
  inspectionMs?: number;
  diagnostic?: CanaryReviewDiagnostic;
};

export class CanaryReviewFailure extends Error {
  readonly diagnostic: CanaryReviewDiagnostic;
  readonly retryAt?: number;
  readonly attempts?: readonly CanaryReviewAttempt[];

  constructor(code: Code, details?: Omit<CanaryReviewDiagnostic, "code">, retryAt?: number,
    attempts?: readonly CanaryReviewAttempt[]) {
    super(code);
    this.diagnostic = readCanaryReviewDiagnostic({ ...details, code })!;
    this.retryAt = retryAt;
    this.attempts = attempts;
  }
}

// A final transport refusal or absent route must not hide the route-specific
// validation that caused the bounded fallback. Prefer an observed rejection.
const genericFallback = new Set<string>([
  "jupiter_http_rejection", "jupiter_provider_failure", "jupiter_coordination_failure", "jupiter_timeout", "jupiter_rate_limited", "jupiter_local_admission", "jupiter_no_route",
  "jupiter_quote_unavailable",
]);
export function firstMeaningfulDiagnostic(attempts: readonly { diagnostic?: CanaryReviewDiagnostic }[]) {
  return attempts.find(attempt => attempt.diagnostic && !genericFallback.has(attempt.diagnostic.code))?.diagnostic;
}
export function lastMeaningfulDiagnostic(attempts: readonly { diagnostic?: CanaryReviewDiagnostic }[]) {
  const last = attempts.at(-1)?.diagnostic;
  const meaningful = attempts.filter(attempt => attempt.diagnostic && !genericFallback.has(attempt.diagnostic.code));
  const chosen = meaningful.at(-1)?.diagnostic;
  if (chosen?.reason === "managed-exact-input-unestablished" && meaningful.length > 1) {
    return meaningful.at(-2)?.diagnostic;
  }
  return chosen
    ?? attempts.findLast(attempt => attempt.diagnostic?.code === "jupiter_no_route")?.diagnostic ?? last;
}

export function canaryReviewFailure(error: unknown, fallback: Code) {
  return error instanceof CanaryReviewFailure
    ? readCanaryReviewDiagnostic(error.diagnostic) ?? { code: fallback }
    : { code: fallback };
}
