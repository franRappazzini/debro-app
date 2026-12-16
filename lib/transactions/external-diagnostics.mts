import { isDeepStrictEqual } from "node:util";
import type { ResolvedTransaction } from "./wire.mts";
import { isSigningTraceId } from "./signing-diagnostics.mts";

export type ExternalCheck = {
  stage: "build-request" | "build-response" | "construction" | "initial-simulation" |
    "wallet-validation" | "signed-simulation" | "lifetime" | "session" | "review";
  phase?: string;
  reason?: string;
  instructionIndex?: number;
  rpcError?: string;
  change?: ReturnType<typeof instructionChange>;
};

const compute = "ComputeBudget111111111111111111111111111111";
function programClass(id?: string) {
  switch (id) {
    case compute: return "compute-budget";
    case "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4": return "jupiter";
    case "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL": return "ata";
    case "L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95": return "lighthouse";
    case undefined: return "missing";
    default: return "other";
  }
}

// Only canonical compute operands cross the diagnostic boundary. Never emit arbitrary data.
function budget(wire: ResolvedTransaction) {
  let limit: number | undefined;
  let microLamportsPerCU: string | undefined;
  for (const ix of wire.instructions) {
    if (ix.program !== compute || ix.accounts.length || !ix.data) continue;
    const data = Buffer.from(ix.data);
    if (data[0] === 2 && data.length === 5) limit ??= data.readUInt32LE(1);
    if (data[0] === 3 && data.length === 9) microLamportsPerCU ??= String(data.readBigUInt64LE(1));
  }
  return { limit, microLamportsPerCU };
}

export function instructionChange(before: ResolvedTransaction, after: ResolvedTransaction, index: number) {
  const original = before.instructions[index];
  const returned = after.instructions[index];
  return { beforeProgram: programClass(original.program), afterProgram: programClass(returned?.program),
    dataEqual: Boolean(returned && isDeepStrictEqual(original.data, returned.data)),
    accountsEqual: Boolean(returned && isDeepStrictEqual(original.accounts, returned.accounts)),
    before: budget(before), after: budget(after) };
}

const phases = new Set(["instruction-policy", "simulation-pre-accounts", "simulation-rpc", "simulation-effects"]);
// Only exact local categories may cross the log boundary, including evidence failures.
const reasons = new Set(`
request-failed rate-limited timeout provider-failure coordination-failure missing-credentials malformed-response
http-error no-route provider-error invalid-amount invalid-integer expired-blockhash session-expired
build-lookup-mismatch changed-mint-multiplier changed-signature-slot changed-swap-cost changed-transaction-message
deactivating-lookup-table expired-build incomplete-lookup-tables invalid-account
invalid-blockhash invalid-build-lookup invalid-external-signing-envelope invalid-instruction
invalid-instruction-data invalid-instruction-index changed-account-set changed-account-permissions
changed-original-instructions unsupported-additional-instruction changed-assertion-target invalid-lookup-account
invalid-lookup-data invalid-lookup-meta invalid-lookup-references invalid-lookup-table invalid-signature-slots
invalid-transaction-accounts invalid-transaction-encoding invalid-transaction-message invalid-transaction-signature
invalid-transaction-size invalid-wallet-signature missing-wallet-signature requires-funding
swap-simulation-unverified unapproved-transaction-message unexpected-blockhash unexpected-build-payer-or-fees
unexpected-build-response unexpected-build-setup unexpected-compute-price unexpected-lighthouse-program
unexpected-signers unexpected-swap-pair unexpected-swap-program unexpected-wallet-signer unresolved-lookup-index
unsupported-lighthouse-structure unsupported-lighthouse-capability unsupported-transaction-version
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
unsupported-finalized-rpc-response incomplete-finalized-effects unexpected-finalized-token-account
`.trim().split(/\s+/u));

const rpcErrors = new Set(`
BlockhashNotFound AccountInUse AccountNotFound ProgramAccountNotFound InsufficientFundsForFee
InsufficientFunds InvalidAccountData InvalidAccountOwner IncorrectProgramId InvalidArgument InvalidInstructionData
Custom BorshIoError ArithmeticOverflow ComputationalBudgetExceeded ProgramFailedToComplete
MissingRequiredSignature SignatureFailure PrivilegeEscalation NotEnoughAccountKeys UninitializedAccount
ReadonlyDataModified ReadonlyLamportChange InvalidSeeds UnsupportedProgramId InvalidAccountForFee
`.trim().split(/\s+/u));

function instructionIndex(value: unknown) {
  const index = typeof value === "bigint" ? Number(value) : value;
  return typeof index === "number" && Number.isInteger(index) && index >= 0 && index <= 255 ? index : undefined;
}

export function recordSimulationError(check: ExternalCheck, error: unknown) {
  const detail = error && typeof error === "object" && "InstructionError" in error ? error.InstructionError : undefined;
  const [index, cause] = Array.isArray(detail) && detail.length === 2 ? detail : [undefined, error];
  const category = typeof cause === "string" ? cause :
    cause && typeof cause === "object" ? Object.keys(cause)[0] : undefined;
  check.instructionIndex = instructionIndex(index);
  check.rpcError = category && rpcErrors.has(category) ? category : undefined;
}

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
      stage, outcome, phase, reason,
      change: reason === "changed-original-instructions" && "change" in check ? check.change : undefined,
      instructionIndex: "instructionIndex" in check ? instructionIndex(check.instructionIndex) : undefined,
      rpcError: "rpcError" in check && check.rpcError && rpcErrors.has(check.rpcError) ? check.rpcError : undefined }));
  } catch {
    // Diagnostics must never influence dispatch or reconciliation.
  }
}
