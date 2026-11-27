/**
 * Provider-independent capability inspection for DeBro Direct signing.
 *
 * The Privy adapter translates `standardWallet.features` and `chains` into
 * these plain flags, and the shared guards consume them. No Privy type leaks
 * into this module, so domain code and tests can use it directly.
 */

import { isDevnetChain, DIRECT_DEVNET_CHAIN } from "../config.mts";
import type { TransactionVersionSupport, WalletCapabilities } from "./contract.mts";

export type { TransactionVersionSupport, WalletCapabilities } from "./contract.mts";

/** Wallet Standard feature name for sign-only transaction requests. */
export const SIGN_TRANSACTION_FEATURE = "solana:signTransaction";

export interface StandardWalletLike {
  readonly features?: Readonly<Record<string, unknown>>;
  readonly chains?: readonly (string | number)[];
  readonly isPrivyWallet?: boolean;
}

/**
 * Derive capability flags from an official Wallet Standard wallet shape. An
 * absent or unreadable feature fails closed (no capability is assumed).
 */
export function readStandardWalletCapabilities(standard: StandardWalletLike | null | undefined): WalletCapabilities {
  const feature = standard?.features?.[SIGN_TRANSACTION_FEATURE] as
    | { signTransaction?: unknown; supportedTransactionVersions?: readonly (string | number)[] }
    | undefined;
  const versions = feature?.supportedTransactionVersions;
  const versionsArray = Array.isArray(versions) ? versions : [];
  const supportsV0 = versionsArray.some((version) => version === 0 || version === "0");
  const supportsLegacy = versionsArray.some((version) => version === "legacy");
  const transactionVersionSupport: TransactionVersionSupport =
    !feature || versionsArray.length === 0 ? "unsupported"
      : supportsV0 ? "legacy-and-v0"
        : supportsLegacy ? "legacy-only" : "unsupported";
  const chains = [...(standard?.chains ?? [])].map(String);
  return {
    hasSignTransactionFeature: typeof feature?.signTransaction === "function",
    transactionVersionSupport,
    supportsDevnetChain: chains.some((chain) =>
      isDevnetChain(chain) || chain.startsWith(DIRECT_DEVNET_CHAIN + ":")),
    isEmbeddedPrivyWallet: standard?.isPrivyWallet === true,
  };
}

/** Capability inspection happens before any signature request is sent. */
export function assertWalletCanSignV0(capabilities: WalletCapabilities): void {
  if (!capabilities.hasSignTransactionFeature) {
    throw new Error("UNSUPPORTED_SIGNING_FEATURE");
  }
  if (capabilities.transactionVersionSupport !== "legacy-and-v0") {
    throw new Error("UNSUPPORTED_TRANSACTION_VERSION");
  }
}
