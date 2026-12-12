import { isSigningTraceId } from "./signing-diagnostics.mts";

export type ExternalCheck = {
  stage: "build-request" | "build-response" | "construction" | "initial-simulation" |
    "wallet-validation" | "signed-simulation" | "lifetime" | "session" | "review";
  phase?: string;
  reason?: string;
};

const phases = new Set(["instruction-policy", "simulation-pre-accounts", "simulation-rpc", "simulation-effects"]);
// Only exact local categories may cross the log boundary, including evidence failures.
const reasons = new Set(`
request-failed rate-limited timeout provider-failure coordination-failure missing-credentials malformed-response
http-error no-route provider-error invalid-amount invalid-integer expired-blockhash session-expired
build-lookup-mismatch changed-mint-multiplier changed-signature-slot changed-swap-cost changed-transaction-message
deactivating-lookup-table duplicate-lighthouse-field expired-build incomplete-lookup-tables invalid-account
invalid-blockhash invalid-build-lookup invalid-external-signing-envelope invalid-instruction
invalid-instruction-data invalid-instruction-index invalid-lighthouse-authority invalid-lighthouse-bound
invalid-lighthouse-count invalid-lighthouse-length invalid-lighthouse-state invalid-lookup-account
invalid-lookup-data invalid-lookup-meta invalid-lookup-references invalid-lookup-table invalid-signature-slots
invalid-transaction-accounts invalid-transaction-encoding invalid-transaction-message invalid-transaction-signature
invalid-transaction-size invalid-wallet-signature missing-wallet-signature requires-funding
swap-simulation-unverified unapproved-transaction-message unexpected-blockhash unexpected-build-payer-or-fees
unexpected-build-response unexpected-build-setup unexpected-compute-price unexpected-lighthouse-program
unexpected-signers unexpected-swap-pair unexpected-swap-program unexpected-wallet-signer unresolved-lookup-index
unsupported-lighthouse-assertion unsupported-lighthouse-field unsupported-transaction-version
duplicate-compute-budget-instruction incomplete-managed-token-effects insufficient-sponsor-balance
invalid-account-snapshot invalid-managed-route-data invalid-native-token-balances invalid-rpc-integer
invalid-token-extension lamport-snapshot-mismatch managed-exact-input-unestablished managed-minimum-output-not-met
managed-okx-commission-unverified managed-simulation-error missing-account-snapshots missing-native-token-balances
packet-changed-or-signed priority-fee-not-independently-derived rpc-or-evidence-unavailable
simulation-loaded-address-mismatch stale-before-simulation stale-or-replaced-simulation
token-post-snapshot-mismatch unexpected-ata-allocation unexpected-ata-create unexpected-ata-creation-cpi
unexpected-existing-output-ata unexpected-managed-fee-account unexpected-managed-input-debit
unexpected-managed-instruction unexpected-managed-native-cost unexpected-managed-platform-fee
unexpected-managed-route-accounts unexpected-managed-swap-effects unexpected-managed-token-identity
unexpected-native-token-backing unexpected-network-fee unexpected-signer-account-state
unexpected-taker-input-balance unexpected-token-authority-or-state unexpected-token-balance-accounts
unexpected-token-layout unexpected-token-owner-or-mint unexpected-token-program unexpected-token-state-change
unexpected-wallet-cpi unexpected-writable-accounts unsupported-compute-limit unsupported-cpi-groups
unsupported-token-extension unverified-investment-token-snapshot unverified-managed-entrypoint
unverified-managed-swap-bounds unverified-priority-fee-or-tip unverified-wallet-cpi
unverified-writable-account-scope invalid-submission missing-settlement-amounts finalized-rpc-unavailable
invalid-finalized-status-response unverified-finalized-execution unverified-finalized-encoding
missing-finalized-metadata contradictory-finalized-metadata unverified-finalized-packet unrelated-finalized-message
changed-finalized-packet changed-finalized-lookups missing-finalized-balances-or-trace changed-finalized-message
unexpected-finalized-failure-effects unexpected-managed-settlement unexpected-finalized-managed-effects
unsupported-finalized-rpc-response
`.trim().split(/\s+/u));

type Outcome = "rejected" | "acknowledged" | "ambiguous" | "pending" | "failed" | "expired" | "succeeded";
export function logExternal(id: string, check: ExternalCheck | { stage: "rpc-submission" | "reconciliation" },
  outcome: Outcome, error?: unknown) {
  try {
    const phase = "phase" in check && check.phase && phases.has(check.phase) ? check.phase : undefined;
    const candidate = ("reason" in check && check.reason) || (error instanceof Error ? error.message : undefined);
    const reason = candidate && reasons.has(candidate) ? candidate :
      outcome === "rejected" || outcome === "pending" ? "unclassified" : undefined;
    const stage = check.stage === "wallet-validation" && reason?.includes("-lighthouse-") ? "lighthouse" : check.stage;
    console.info(JSON.stringify({ event: "external_build_diagnostic", orderId: isSigningTraceId(id) ? id : undefined,
      stage, outcome, phase, reason }));
  } catch {
    // Diagnostics must never influence dispatch or reconciliation.
  }
}
