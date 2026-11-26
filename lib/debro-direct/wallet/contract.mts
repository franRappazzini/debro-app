/**
 * Provider-independent wallet contract for DeBro Direct. The Privy adapter
 * translates official SDK objects into these plain values; domain/page code
 * never receives Privy types.
 */

import { sameAddress } from "../address.mts";
import { isDevnetChain } from "../config.mts";
import { inspectSignedWire, type WireInspection } from "../wire.mts";

export interface WalletCandidate {
  readonly address: string;
  readonly source: string;
  readonly chains: readonly string[];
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

export type WalletGuardError = "NOT_CONNECTED" | "SIGNER_MISMATCH" | "UNSUPPORTED_NETWORK";

/** Authentication is not signing authority: the exact signer must match. */
export function assertSignerMatches(
  candidate: WalletCandidate,
  intendedSigner: string,
): asserts candidate is WalletCandidate {
  if (!sameAddress(candidate.address, intendedSigner)) throw new Error("SIGNER_MISMATCH");
}

export function assertWalletSupportsDevnet(candidate: WalletCandidate): void {
  if (!candidate.chains.some(isDevnetChain)) throw new Error("UNSUPPORTED_NETWORK");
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

export interface SignOutcome {
  readonly status: "structurally-valid-unverified" | "unsupported-wallet" | "rejected" | "error";
  readonly inspection: WireInspection | null;
  readonly message: string;
  readonly signed?: Uint8Array;
}

/**
 * Classify the response of Privy's official signTransaction hook. A structurally
 * valid response is explicitly reported as cryptographically unverified; it is
 * never described as a verified signature or as permission to broadcast.
 */
export function classifySignResult(signed: Uint8Array, unsigned: Uint8Array): SignOutcome {
  const inspection = inspectSignedWire(signed, unsigned);
  if (inspection.kind === "raw-64-byte-signature") {
    return {
      status: "unsupported-wallet",
      inspection,
      message: "This sign-only wallet returned a raw signature, not a signed v0 transaction.",
    };
  }
  if (inspection.kind !== "structurally-valid-unverified") {
    return {
      status: "error",
      inspection,
      message: "The wallet response is not a structurally valid signed v0 transaction for these bytes.",
    };
  }
  return {
    status: "structurally-valid-unverified",
    inspection,
    message: "Structurally valid signed v0 response. Ed25519 signature NOT cryptographically verified. Nothing was broadcast.",
    signed,
  };
}
