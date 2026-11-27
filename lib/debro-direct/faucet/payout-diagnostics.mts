/**
 * Non-sensitive diagnostics for the Devnet faucet payout path.
 *
 * Every value written here is either a fixed internal code or a public Solana
 * identifier (signature, blockhash, block height). No key, token, signed byte,
 * Privy id, wallet, RPC URL, SQL detail or raw error text is ever included.
 * All callers pass already-validated fields through the helpers below.
 */

import {
  isSolanaError, SolanaError,
  SOLANA_ERROR__JSON_RPC__SERVER_ERROR_SEND_TRANSACTION_PREFLIGHT_FAILURE,
  SOLANA_ERROR__TRANSACTION_ERROR__BLOCKHASH_NOT_FOUND,
} from "@debro-direct/solana-kit";

export type FaucetPayoutDiagnosticCode =
  | "rpc-timeout"
  | "blockhash-expired"
  | "preflight-rejected"
  | "send-rejected"
  | "signature-unknown"
  | "unknown-outcome";

export type FaucetPayoutDiagnosticStage = "prepare" | "submit" | "reconcile";

const hints: Readonly<Record<FaucetPayoutDiagnosticCode, string>> = {
  "rpc-timeout": "RPC deadline before an authoritative result; recheck status after the blockhash expires.",
  "blockhash-expired": "Lifetime expired; the recorded signature cannot land. Status recheck releases the claim as failed.",
  "preflight-rejected": "RPC preflight rejected the payout; no broadcast was confirmed. Status recheck releases the claim after expiry.",
  "send-rejected": "RPC rejected the send; no authoritative delivery. Status recheck releases the claim after expiry.",
  "signature-unknown": "Signature is absent from Devnet while its blockhash is live; recheck after expiry.",
  "unknown-outcome": "Outcome is indeterminate; hold the claim and recheck status with finalized evidence.",
};

export function faucetPayoutDiagnosticHint(code: FaucetPayoutDiagnosticCode): string {
  return hints[code];
}

/** Classify an RPC failure using only a closed set of safe codes. */
export function classifyFaucetRpcFailure(error: unknown): FaucetPayoutDiagnosticCode {
  if (error instanceof DOMException && error.name === "TimeoutError") return "rpc-timeout";
  if ((error as { readonly name?: unknown } | null)?.name === "TimeoutError") return "rpc-timeout";
  if (isSolanaError(error, SOLANA_ERROR__JSON_RPC__SERVER_ERROR_SEND_TRANSACTION_PREFLIGHT_FAILURE)) {
    return "preflight-rejected";
  }
  if (isSolanaError(error, SOLANA_ERROR__TRANSACTION_ERROR__BLOCKHASH_NOT_FOUND)) return "blockhash-expired";
  if (error instanceof SolanaError || isSolanaError(error)) return "send-rejected";
  return "unknown-outcome";
}

const base58 = /^[1-9A-HJ-NP-Za-km-z]{32,88}$/u;
const height = /^(0|[1-9][0-9]{0,19})$/u;

function publicIdentifier(value: unknown, pattern: RegExp): string | null {
  return typeof value === "string" && pattern.test(value) ? value : null;
}

/**
 * Emit one structured, queryable line. Vercel log queries can filter on
 * `event`, `stage` and `code`; the public identifiers identify the exact
 * attempt without disclosing anything user-specific or secret.
 */
export function logFaucetPayoutDiagnostic(input: {
  readonly stage: FaucetPayoutDiagnosticStage;
  readonly code: FaucetPayoutDiagnosticCode;
  readonly signature?: unknown;
  readonly blockhash?: unknown;
  readonly lastValidBlockHeight?: unknown;
  readonly observedBlockHeight?: unknown;
}): void {
  const line = {
    event: "debro_direct_faucet_payout_diagnostic",
    stage: input.stage,
    code: input.code,
    hint: hints[input.code],
    signature: publicIdentifier(input.signature, base58),
    blockhash: publicIdentifier(input.blockhash, base58),
    lastValidBlockHeight: publicIdentifier(input.lastValidBlockHeight, height),
    observedBlockHeight: publicIdentifier(input.observedBlockHeight, height),
  };
  console.warn(JSON.stringify(line));
}
