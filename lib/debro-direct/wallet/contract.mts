/**
 * Provider-independent wallet contract for DeBro Direct. The Privy adapter
 * translates official SDK objects into these plain values; domain/page code
 * never receives Privy types.
 *
 * Signing responses are normalized here, but every accepted form is verified
 * against the exact original message bytes and the expected signer before it
 * can become a broadcastable wire.
 */

import { sameAddress } from "../address.mts";
import { isDevnetChain } from "../config.mts";
import {
  buildSignedWire, describeWireResponse, inspectSignedWire, normalizeResponseBytes,
  type WireDiagnostic, type WireInspection,
} from "../wire.mts";
import { assertWalletCanSignV0 as assertCapabilitiesCanSignV0 } from "./capabilities.mts";
import { signatureFromWire, verifyEd25519 } from "./signature.mts";

/** The unsigned wire is v0, so a signer must accept legacy or v0 transactions. */
export type TransactionVersionSupport = "legacy-only" | "legacy-and-v0" | "unsupported";

export interface WalletCapabilities {
  /** `solana:signTransaction` feature is advertised by the standard wallet. */
  readonly hasSignTransactionFeature: boolean;
  /** Whether the feature accepts the v0 wire (legacy-only is not enough). */
  readonly transactionVersionSupport: TransactionVersionSupport;
  /** The standard wallet advertises the Devnet chain to sign on. */
  readonly supportsDevnetChain: boolean;
  /** Privy embedded wallets keep using the official useSignTransaction hook. */
  readonly isEmbeddedPrivyWallet: boolean;
}

export interface WalletCandidate {
  readonly address: string;
  readonly source: string;
  readonly chains: readonly string[];
  readonly capabilities: WalletCapabilities;
}

export interface WalletSelection {
  readonly wallet: WalletCandidate | null;
  readonly reason: "none" | "matched-preference" | "matched-signer" | "most-recent";
}

/**
 * Privy v3 orders `useWallets()` from most recently connected first and does not
 * expose a supported `setActiveWallet` for Solana. Selection is therefore local
 * to this adapter: an explicit user preference wins, then an address matching
 * the intended signer, then the most recent wallet.
 */
export function selectSolanaWallet(
  wallets: readonly WalletCandidate[],
  intendedSigner?: string | null,
  preferredAddress?: string | null,
): WalletSelection {
  if (wallets.length === 0) return { wallet: null, reason: "none" };
  const preferred = preferredAddress
    ? wallets.find((wallet) => sameAddress(wallet.address, preferredAddress))
    : undefined;
  if (preferred) return { wallet: preferred, reason: "matched-preference" };
  const signerMatch = intendedSigner
    ? wallets.find((wallet) => sameAddress(wallet.address, intendedSigner))
    : undefined;
  if (signerMatch) return { wallet: signerMatch, reason: "matched-signer" };
  return { wallet: wallets[0] ?? null, reason: "most-recent" };
}

export type WalletGuardError =
  | "NOT_CONNECTED"
  | "SIGNER_MISMATCH"
  | "UNSUPPORTED_NETWORK"
  | "UNSUPPORTED_SIGNING_FEATURE"
  | "UNSUPPORTED_TRANSACTION_VERSION";

/** Authentication is not signing authority: the exact signer must match. */
export function assertSignerMatches(
  candidate: WalletCandidate,
  intendedSigner: string,
): asserts candidate is WalletCandidate {
  if (!sameAddress(candidate.address, intendedSigner)) throw new Error("SIGNER_MISMATCH");
}

export function assertWalletSupportsDevnet(candidate: WalletCandidate): void {
  if (!candidate.chains.some(isDevnetChain) || !candidate.capabilities.supportsDevnetChain) {
    throw new Error("UNSUPPORTED_NETWORK");
  }
}

/** Capability inspection happens before any signature request is sent. */
export function assertWalletCanSignV0(candidate: WalletCandidate): void {
  assertCapabilitiesCanSignV0(candidate.capabilities);
}

export function isUserRejection(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const name = "name" in error && typeof error.name === "string" ? error.name : "";
  const message = "message" in error && typeof error.message === "string" ? error.message : "";
  const code = "code" in error && typeof error.code === "number" ? error.code : -1;
  return (
    /user.?reject|user.?denied|user.?cancel/i.test(`${name} ${message}`) ||
    /not.?approved|rejected/i.test(message) ||
    code === 4001
  );
}

export type SignStatus = "verified" | "invalid-signature" | "unsupported-wallet" | "rejected" | "error";

/**
 * Closed, internal reason codes for non-verified signing outcomes. The panel
 * maps these to fixed i18n copy; raw wallet/SDK error text is never rendered.
 */
export type SignErrorCode =
  | "unsupported-feature"
  | "unsupported-version"
  | "unsupported-network"
  | "signer-mismatch"
  | "unexpected-response-shape"
  | "signature-count"
  | "non-canonical-message"
  | "transaction-version"
  | "message-mismatch"
  | "malformed-response"
  | "invalid-signature"
  | "wallet-error";

export interface SignOutcome {
  readonly status: SignStatus;
  readonly inspection: WireInspection | null;
  /** Internal diagnostic only; never shown to the user. */
  readonly message: string;
  /** Present on every non-verified, non-rejected outcome. */
  readonly code?: SignErrorCode;
  /** Closed structural facts about the response; never contains bytes. */
  readonly diagnostic?: WireDiagnostic;
  /** A broadcastable v0 wire, available only after Ed25519 verification. */
  readonly signed?: Uint8Array;
}

/**
 * Extract the signing payload from the exact object Privy's SDK returns.
 * `useSignTransaction` resolves to `{signedTransaction}`, but a few wallets
 * wrap that in a one-element array or return the bytes/string directly.
 * Unknown objects are rejected; no field is guessed or normalized by content.
 */
export function extractSignedTransaction(result: unknown): unknown {
  if (result instanceof Uint8Array || typeof result === "string" || result instanceof ArrayBuffer) return result;
  if (Array.isArray(result)) {
    return result.length === 1 ? extractSignedTransaction(result[0]) : null;
  }
  if (result !== null && typeof result === "object" && "signedTransaction" in result) {
    return (result as { readonly signedTransaction: unknown }).signedTransaction;
  }
  return null;
}

function invalidCode(reason: WireInspection["reason"]): SignErrorCode {
  switch (reason) {
    case "signature-count":
    case "too-short": return "signature-count";
    case "signature-count-encoding": return "non-canonical-message";
    case "version": return "transaction-version";
    case "message-mismatch": return "message-mismatch";
    case "zero-signature": return "invalid-signature";
    default: return "malformed-response";
  }
}

/**
 * Normalize and cryptographically verify a wallet response. Only a response
 * whose signature verifies over the EXACT unsigned message against the exact
 * expected signer is reported as `verified`. A raw 64-byte signature is
 * reattached to the exact original message (never recompiled) before the same
 * verification; if it cannot be verified it is rejected.
 */
export async function classifySignResult(
  response: unknown,
  unsigned: Uint8Array,
  expectedSigner: string,
): Promise<SignOutcome> {
  const diagnostic = describeWireResponse(response, unsigned);
  const bytes = normalizeResponseBytes(response);
  if (!bytes) {
    return {
      status: "error",
      inspection: null,
      diagnostic,
      code: "unexpected-response-shape",
      message: "The wallet response was not a supported byte container. Nothing was sent.",
    };
  }

  const inspection = inspectSignedWire(bytes, unsigned);
  if (inspection.kind === "raw-64-byte-signature") {
    const wire = buildSignedWire(bytes, unsigned);
    const signature = wire ? signatureFromWire(wire) : null;
    const verified = Boolean(wire && signature &&
      await verifyEd25519(signature, unsigned.subarray(65), expectedSigner));
    if (!wire || !verified) {
      return {
        status: "invalid-signature",
        inspection,
        diagnostic,
        code: "invalid-signature",
        message: "The wallet returned a raw signature that could not be verified for this signer and these exact bytes.",
      };
    }
    return {
      status: "verified",
      inspection,
      diagnostic,
      message: "Signature verified against the exact message and fee payer. Nothing was broadcast.",
      signed: wire,
    };
  }
  if (inspection.kind !== "structurally-valid") {
    const code = invalidCode(inspection.reason);
    return {
      status: "error",
      inspection,
      diagnostic,
      code,
      message: "The wallet response is not a structurally valid signed v0 transaction for these bytes.",
    };
  }
  const signature = signatureFromWire(bytes);
  if (!signature || !await verifyEd25519(signature, unsigned.subarray(65), expectedSigner)) {
    return {
      status: "invalid-signature",
      inspection,
      diagnostic,
      code: "invalid-signature",
      message: "The signature did not verify against the exact message and fee payer. Nothing was broadcast.",
    };
  }
  return {
    status: "verified",
    inspection,
    diagnostic,
    message: "Signature verified against the exact message and fee payer. Nothing was broadcast.",
    signed: bytes,
  };
}
