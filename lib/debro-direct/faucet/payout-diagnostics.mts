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
  SOLANA_ERROR__JSON_RPC__SERVER_ERROR_MIN_CONTEXT_SLOT_NOT_REACHED,
  SOLANA_ERROR__JSON_RPC__SERVER_ERROR_SEND_TRANSACTION_PREFLIGHT_FAILURE,
  SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR,
  SOLANA_ERROR__TRANSACTION_ERROR__BLOCKHASH_NOT_FOUND,
} from "@debro-direct/solana-kit";

export type FaucetPayoutDiagnosticCode =
  | "rpc-timeout"
  | "rpc-rate-limited"
  | "rpc-error"
  | "rpc-precheck-failed"
  | "context-slot-rejected"
  | "blockhash-expired"
  | "preflight-rejected"
  | "send-rejected"
  | "signature-unknown"
  | "unknown-outcome";

export type FaucetPayoutDiagnosticStage = "prepare" | "submit" | "reconcile";

/**
 * Raised at the HTTP transport boundary for a JSON-RPC body with code 429.
 * Kit 8 cannot format that unmapped code and would otherwise throw a generic
 * TypeError, hiding a provider rate limit behind an unclassified outcome.
 * Only the numeric code is retained; the response body is never exposed.
 */
export class FaucetRpcRateLimitError extends Error {
  readonly rpcErrorCode = 429;

  constructor() {
    super("Devnet RPC rate limit");
    this.name = "FaucetRpcRateLimitError";
  }
}

/** Non-2xx HTTP response from the provider; only the numeric status is retained. */
export class FaucetRpcHttpError extends Error {
  readonly statusCode: number;

  constructor(statusCode: number) {
    super("Devnet RPC unavailable");
    this.name = "FaucetRpcHttpError";
    this.statusCode = statusCode;
  }
}

const hints: Readonly<Record<FaucetPayoutDiagnosticCode, string>> = {
  "rpc-timeout": "RPC deadline before an authoritative result; recheck status after the blockhash expires.",
  "rpc-rate-limited": "The Devnet RPC provider declined the request; no authoritative delivery. Recheck status after expiry.",
  "rpc-error": "The Devnet RPC response could not be classified; no authoritative delivery. Recheck status after expiry.",
  "rpc-precheck-failed": "A pre-send Devnet check failed; no signed wire was broadcast. Recheck status after expiry.",
  "context-slot-rejected": "The RPC node had not reached the requested context slot; no send was accepted. Recheck status after expiry.",
  "blockhash-expired": "Lifetime expired; the recorded signature cannot land. Status recheck releases the claim as failed.",
  "preflight-rejected": "RPC preflight rejected the payout; no broadcast was confirmed. Status recheck releases the claim after expiry.",
  "send-rejected": "RPC rejected the send; no authoritative delivery. Status recheck releases the claim after expiry.",
  "signature-unknown": "Signature is absent from Devnet while its blockhash is live; recheck after expiry.",
  "unknown-outcome": "Outcome is indeterminate; hold the claim and recheck status with finalized evidence.",
};

export function faucetPayoutDiagnosticHint(code: FaucetPayoutDiagnosticCode): string {
  return hints[code];
}

/** Only closed, non-sensitive numeric codes are ever carried into a log line. */
const knownRpcCodes: ReadonlySet<number> = new Set([
  -32002, // sendTransaction preflight failure
  -32016, // minimum context slot not reached
  429, // provider rate limit
  500, // provider internal error
  503, // provider unavailable
]);

export interface FaucetRpcFailure {
  readonly code: FaucetPayoutDiagnosticCode;
  /** Closed numeric provider/Solana code, or null when unavailable. */
  readonly rpcErrorCode: number | null;
}

function errorCode(error: unknown): number | null {
  if (error instanceof SolanaError) {
    const code = error.context.__code;
    return typeof code === "number" && Number.isSafeInteger(code) && knownRpcCodes.has(code) ? code : null;
  }
  const context = (error as { readonly context?: { readonly __code?: unknown } } | null)?.context;
  const code = context?.__code;
  return typeof code === "number" && Number.isSafeInteger(code) && knownRpcCodes.has(code) ? code : null;
}

function httpStatus(error: unknown): number | null {
  const context = (error as { readonly context?: { readonly statusCode?: unknown } } | null)?.context;
  return context?.statusCode === 429 ? 429 : null;
}

/**
 * Classify an RPC failure using only a closed set of safe codes. A transport
 * error from an unfamiliar JSON-RPC error code (for example a provider 429)
 * is *not* a SolanaError; it must never be reported as a generic send failure.
 */
export function classifyFaucetRpcFailureDetailed(error: unknown): FaucetRpcFailure {
  if (error instanceof DOMException && error.name === "TimeoutError") {
    return { code: "rpc-timeout", rpcErrorCode: null };
  }
  if ((error as { readonly name?: unknown } | null)?.name === "TimeoutError") {
    return { code: "rpc-timeout", rpcErrorCode: null };
  }
  if (isSolanaError(error, SOLANA_ERROR__JSON_RPC__SERVER_ERROR_SEND_TRANSACTION_PREFLIGHT_FAILURE)) {
    return { code: "preflight-rejected", rpcErrorCode: -32002 };
  }
  if (isSolanaError(error, SOLANA_ERROR__TRANSACTION_ERROR__BLOCKHASH_NOT_FOUND)) {
    return { code: "blockhash-expired", rpcErrorCode: null };
  }
  if (isSolanaError(error, SOLANA_ERROR__JSON_RPC__SERVER_ERROR_MIN_CONTEXT_SLOT_NOT_REACHED)) {
    return { code: "context-slot-rejected", rpcErrorCode: -32016 };
  }
  if (error instanceof FaucetRpcRateLimitError || httpStatus(error) === 429 || errorCode(error) === 429) {
    return { code: "rpc-rate-limited", rpcErrorCode: 429 };
  }
  if (error instanceof FaucetRpcHttpError) {
    return { code: "rpc-error", rpcErrorCode: null };
  }
  if (isSolanaError(error, SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR)) {
    return { code: "rpc-error", rpcErrorCode: null };
  }
  if (error instanceof SolanaError || isSolanaError(error)) {
    const code = errorCode(error);
    return { code: code === null ? "send-rejected" : "rpc-error", rpcErrorCode: code };
  }
  // Kit 8 cannot format unknown JSON-RPC codes and throws a plain TypeError
  // while building the error message. Treat it as an unclassified RPC result,
  // never as an on-chain send rejection.
  if (error instanceof TypeError) return { code: "rpc-error", rpcErrorCode: null };
  return { code: "unknown-outcome", rpcErrorCode: null };
}

/** Verdict-only wrapper retained for existing callers. */
export function classifyFaucetRpcFailure(error: unknown): FaucetPayoutDiagnosticCode {
  return classifyFaucetRpcFailureDetailed(error).code;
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
  readonly rpcErrorCode?: number | null;
  readonly signature?: unknown;
  readonly blockhash?: unknown;
  readonly lastValidBlockHeight?: unknown;
  readonly observedBlockHeight?: unknown;
}): void {
  const code = input.rpcErrorCode;
  const rpcErrorCode = typeof code === "number" && Number.isSafeInteger(code) && knownRpcCodes.has(code)
    ? code : null;
  const line = {
    event: "debro_direct_faucet_payout_diagnostic",
    stage: input.stage,
    code: input.code,
    hint: hints[input.code],
    rpcErrorCode,
    signature: publicIdentifier(input.signature, base58),
    blockhash: publicIdentifier(input.blockhash, base58),
    lastValidBlockHeight: publicIdentifier(input.lastValidBlockHeight, height),
    observedBlockHeight: publicIdentifier(input.observedBlockHeight, height),
  };
  console.warn(JSON.stringify(line));
}
