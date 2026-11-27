"use client";

import { useCallback, useMemo, useState } from "react";
import { usePrivy } from "@privy-io/react-auth";
import {
  useSignTransaction,
  useWallets,
  type ConnectedStandardSolanaWallet,
} from "@privy-io/react-auth/solana";
import { DIRECT_DEVNET_CHAIN } from "../config.mts";
import { readDevnetRpcConfig } from "../rpc-config.mts";
import {
  assertSignerMatches,
  assertWalletCanSignV0,
  assertWalletSupportsDevnet,
  classifySignResult,
  isUserRejection,
  selectSolanaWallet,
  type SignOutcome,
  type WalletCandidate,
} from "./contract.mts";
import { readStandardWalletCapabilities } from "./capabilities.mts";

export interface DirectWalletState {
  readonly ready: boolean;
  readonly authenticated: boolean;
  readonly wallets: readonly WalletCandidate[];
  readonly selected: WalletCandidate | null;
  readonly select: (address: string) => void;
  readonly connect: () => void;
  readonly sign: (unsigned: Uint8Array, intendedSigner: string) => Promise<SignOutcome>;
}

function guardMessage(error: unknown): string | null {
  if (!(error instanceof Error)) return null;
  switch (error.message) {
    case "SIGNER_MISMATCH": return "SIGNER_MISMATCH";
    case "UNSUPPORTED_NETWORK": return "UNSUPPORTED_NETWORK";
    case "UNSUPPORTED_SIGNING_FEATURE":
      return "This wallet does not support solana:signTransaction. Use a wallet that can sign v0 Devnet transactions.";
    case "UNSUPPORTED_TRANSACTION_VERSION":
      return "This wallet cannot sign v0 transactions. Use a wallet that supports versioned transactions.";
    default: return null;
  }
}

/**
 * The only module allowed to translate Privy's official Solana wallet objects
 * into the DeBro Direct wallet contract. It never signs silently, never accesses
 * private keys and never sends or confirms a transaction.
 */
export function useDirectSolanaWallet(): DirectWalletState {
  const { ready, authenticated, connectWallet } = usePrivy();
  const { wallets, ready: walletsReady } = useWallets();
  const { signTransaction } = useSignTransaction();
  const [preferredAddress, setPreferredAddress] = useState<string | null>(null);

  const candidates = useMemo<readonly WalletCandidate[]>(() => wallets.map((wallet) => ({
    address: wallet.address,
    source: wallet.standardWallet?.name ?? "Solana wallet",
    chains: [...(wallet.standardWallet?.chains ?? [])].map(String),
    capabilities: readStandardWalletCapabilities(wallet.standardWallet),
  })), [wallets]);

  const byAddress = useMemo(() => new Map<string, ConnectedStandardSolanaWallet>(
    wallets.map((wallet) => [wallet.address, wallet]),
  ), [wallets]);

  const selected = useMemo(
    () => selectSolanaWallet(candidates, undefined, preferredAddress).wallet,
    [candidates, preferredAddress],
  );

  const sign = useCallback(async (unsigned: Uint8Array, intendedSigner: string): Promise<SignOutcome> => {
    // Fail closed before invoking Privy: the official hook throws when Devnet
    // RPCs are not configured. Keep that failure inline, never a page crash.
    if (!readDevnetRpcConfig().ok) {
      return { status: "error", inspection: null, message: "Devnet RPC configuration is missing or invalid." };
    }
    if (!ready || !authenticated) {
      return { status: "error", inspection: null, message: "Connect a Solana wallet first." };
    }
    if (typeof signTransaction !== "function") {
      return { status: "error", inspection: null, message: "This wallet cannot sign Devnet transactions." };
    }
    // Re-select against the exact signer carried by the prepared transaction.
    const selection = selectSolanaWallet(candidates, intendedSigner, preferredAddress);
    if (!selection.wallet) {
      return { status: "error", inspection: null, message: "No Solana wallet is connected." };
    }
    const raw = byAddress.get(selection.wallet.address);
    if (!raw) {
      return { status: "error", inspection: null, message: "The selected wallet is no longer connected." };
    }
    try {
      assertSignerMatches(selection.wallet, intendedSigner);
      assertWalletSupportsDevnet(selection.wallet);
      assertWalletCanSignV0(selection.wallet);
      // Embedded wallets sign through Privy's official hook. A compatible
      // external wallet uses the ConnectedStandardSolanaWallet wrapper of the
      // same solana:signTransaction feature. `signAndSendTransaction` is never
      // used: this flow only signs, the server submits after verification.
      const result = selection.wallet.capabilities.isEmbeddedPrivyWallet
        ? await signTransaction({ transaction: unsigned, wallet: raw, chain: DIRECT_DEVNET_CHAIN })
        : { signedTransaction: (await raw.signTransaction({ transaction: unsigned, chain: DIRECT_DEVNET_CHAIN })).signedTransaction };
      const signed = result?.signedTransaction;
      if (!(signed instanceof Uint8Array)) {
        return {
          status: "error",
          inspection: null,
          message: "The wallet returned an unexpected signing response.",
        };
      }
      return await classifySignResult(signed, unsigned, intendedSigner);
    } catch (error) {
      const guarded = guardMessage(error);
      if (guarded) return { status: "error", inspection: null, message: guarded };
      if (isUserRejection(error)) {
        return { status: "rejected", inspection: null, message: "Signature request was rejected or cancelled." };
      }
      return {
        status: "error",
        inspection: null,
        message: error instanceof Error ? error.message : "The wallet could not sign this transaction.",
      };
    }
  }, [ready, authenticated, candidates, preferredAddress, byAddress, signTransaction]);

  return {
    ready: ready && walletsReady,
    authenticated,
    wallets: candidates,
    selected,
    select: setPreferredAddress,
    connect: connectWallet,
    sign,
  };
}
