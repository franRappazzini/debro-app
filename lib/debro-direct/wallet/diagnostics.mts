/**
 * Privacy-safe diagnostics for the DeBro Direct wallet signing boundary.
 *
 * Every field is a closed code, a non-negative structural counter or a boolean.
 * No private key, signature, signed/unsigned transaction byte, base64/hex
 * encoding, address, blockhash value, instruction data, wallet name, user id,
 * SDK error text or RPC detail is logged.
 */

import type { WireDiagnostic } from "../wire.mts";

export type WalletSignDiagnosticCode =
  | "verified"
  | "unexpected-response-shape"
  | "signature-count"
  | "non-canonical-message"
  | "transaction-version"
  | "message-mismatch"
  | "malformed-response"
  | "invalid-signature"
  | "unsupported-feature"
  | "unsupported-version"
  | "unsupported-network"
  | "signer-mismatch"
  | "rejected"
  | "wallet-error";

const allowedCodes: ReadonlySet<string> = new Set<WalletSignDiagnosticCode>([
  "verified", "unexpected-response-shape", "signature-count", "non-canonical-message",
  "transaction-version", "message-mismatch", "malformed-response", "invalid-signature",
  "unsupported-feature", "unsupported-version", "unsupported-network", "signer-mismatch",
  "rejected", "wallet-error",
]);

function closedCount(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 2048 ? value : null;
}

/** Emit one structured line per signing outcome; never interpolate raw input. */
export function logWalletSignDiagnostic(
  code: WalletSignDiagnosticCode,
  diagnostic: WireDiagnostic | null,
): void {
  if (!allowedCodes.has(code)) return;
  const diff = diagnostic?.messageDiff;
  console.warn(JSON.stringify({
    event: "debro_direct_wallet_sign_response",
    code,
    container: diagnostic?.container ?? null,
    byteLength: closedCount(diagnostic?.byteLength),
    textLength: closedCount(diagnostic?.textLength),
    exact64: diagnostic?.exact64 ?? null,
    signatureCount: closedCount(diagnostic?.signatureCount),
    signaturePrefixCanonical: diagnostic?.signaturePrefixCanonical ?? null,
    signaturePrefixMatches: diagnostic?.signaturePrefixMatches ?? null,
    hasV0Header: diagnostic?.hasV0Header ?? null,
    messageMatchesUnsigned: diagnostic?.messageMatchesUnsigned ?? null,
    parser: diagnostic?.parser ?? null,
    reason: diagnostic?.reason ?? null,
    messageDiffCategory: diff?.category ?? null,
    diffVersionMatches: diff?.versionMatches ?? null,
    diffHeaderMatches: diff?.headerMatches ?? null,
    diffAccountKeyCountMatches: diff?.accountKeyCountMatches ?? null,
    diffAccountKeysMatch: diff?.accountKeysMatch ?? null,
    diffFeePayerMatches: diff?.feePayerMatches ?? null,
    diffBlockhashMatches: diff?.blockhashMatches ?? null,
    diffInstructionCountMatches: diff?.instructionCountMatches ?? null,
    diffFirstInstructionIndex: closedCount(diff?.firstDifferentInstructionIndex),
    diffInstructionProgramMatches: diff?.instructionProgramMatches ?? null,
    diffInstructionAccountsMatch: diff?.instructionAccountsMatch ?? null,
    diffInstructionDataMatches: diff?.instructionDataMatches ?? null,
    diffLookupCountMatches: diff?.lookupCountMatches ?? null,
    diffLookupAddressesMatch: diff?.lookupAddressesMatch ?? null,
    unsignedAccountKeyCount: closedCount(diff?.unsignedAccountKeyCount),
    signedAccountKeyCount: closedCount(diff?.signedAccountKeyCount),
    unsignedInstructionCount: closedCount(diff?.unsignedInstructionCount),
    signedInstructionCount: closedCount(diff?.signedInstructionCount),
    unsignedLookupCount: closedCount(diff?.unsignedLookupCount),
    signedLookupCount: closedCount(diff?.signedLookupCount),
    addedInstructionCount: closedCount(diff?.addedInstructionCount),
    addedComputeBudgetLimitCount: closedCount(diff?.addedComputeBudgetLimitCount),
    addedComputeBudgetPriceCount: closedCount(diff?.addedComputeBudgetPriceCount),
    addedComputeBudgetOtherCount: closedCount(diff?.addedComputeBudgetOtherCount),
    addedUnknownProgramCount: closedCount(diff?.addedUnknownProgramCount),
    addedAccountKeyCount: closedCount(diff?.addedAccountKeyCount),
    addedInstructionsAlignment: diff?.addedInstructionsAlignment ?? null,
    addedInstructionsAllComputeBudget: diff?.addedInstructionsAllComputeBudget ?? null,
  }));
}
