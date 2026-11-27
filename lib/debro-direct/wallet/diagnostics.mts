/**
 * Privacy-safe diagnostics for the DeBro Direct wallet signing boundary.
 *
 * Every field is a closed code, a non-negative structural counter or a boolean.
 * No private key, signature, signed/unsigned transaction byte, base64/hex
 * encoding, wallet address, user id, SDK error text or RPC detail is logged.
 */

import type { WireDiagnostic } from "../wire.mts";

export type WalletSignDiagnosticCode =
  | "verified"
  | "unexpected-response-shape"
  | "signature-count"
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
  "verified", "unexpected-response-shape", "signature-count", "transaction-version",
  "message-mismatch", "malformed-response", "invalid-signature", "unsupported-feature",
  "unsupported-version", "unsupported-network", "signer-mismatch", "rejected", "wallet-error",
]);

function closedCount(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 4096 ? value : null;
}

/** Emit one structured line per signing outcome; never interpolate raw input. */
export function logWalletSignDiagnostic(
  code: WalletSignDiagnosticCode,
  diagnostic: WireDiagnostic | null,
): void {
  if (!allowedCodes.has(code)) return;
  console.warn(JSON.stringify({
    event: "debro_direct_wallet_sign_response",
    code,
    container: diagnostic?.container ?? null,
    byteLength: closedCount(diagnostic?.byteLength),
    textLength: closedCount(diagnostic?.textLength),
    exact64: diagnostic?.exact64 ?? null,
    signatureCount: closedCount(diagnostic?.signatureCount),
    hasV0Header: diagnostic?.hasV0Header ?? null,
    messageMatchesUnsigned: diagnostic?.messageMatchesUnsigned ?? null,
    parser: diagnostic?.parser ?? null,
    reason: diagnostic?.reason ?? null,
  }));
}
