"use client";

import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useModalStatus, usePrivy, useUser, type User } from "@privy-io/react-auth";
import {
  useCreateWallet,
  useSignTransaction,
  useWallets,
  type ConnectedStandardSolanaWallet,
} from "@privy-io/react-auth/solana";
import { DIRECT_DEVNET_CHAIN } from "../config.mts";
import { describeWireResponse } from "../wire.mts";
import { readDevnetRpcConfig } from "../rpc-config.mts";
import {
  assertSignerMatches,
  assertWalletCanSignV0,
  assertWalletSupportsDevnet,
  classifySignResult,
  extractSignedTransaction,
  isUserRejection,
  selectSolanaWallet,
  type SignErrorCode,
  type SignOutcome,
  type WalletCandidate,
} from "./contract.mts";
import { readStandardWalletCapabilities } from "./capabilities.mts";
import { logWalletSignDiagnostic } from "./diagnostics.mts";

export interface DirectWalletState {
  readonly ready: boolean;
  readonly authenticated: boolean;
  readonly availability: "loading" | "creating" | "unavailable" | "disconnected" | "available";
  readonly retry: () => void;
  readonly wallets: readonly WalletCandidate[];
  readonly selected: WalletCandidate | null;
  readonly select: (address: string) => void;
  readonly connect: () => void;
  readonly sign: (unsigned: Uint8Array, intendedSigner: string) => Promise<SignOutcome>;
}

type Provisioning = "creating" | "hydrating" | "unavailable";
const provisioning = new Map<string, Promise<Provisioning>>();
const DirectWalletContext = createContext<DirectWalletState | null>(null);

export function DirectWalletProvider({ children }: { children: ReactNode }) {
  const wallet = useDirectSolanaWallet();
  return <DirectWalletContext.Provider value={wallet}>{children}</DirectWalletContext.Provider>;
}

export function useDirectWallet() {
  const wallet = useContext(DirectWalletContext);
  if (!wallet) throw new Error("Direct wallet provider unavailable");
  return wallet;
}

function linkedSolanaWallets(user: User | null) {
  return (user?.linkedAccounts ?? []).filter(account => account.type === "wallet")
    .filter(account => account.chainType === "solana");
}

/** Map internal guard errors to closed codes; never to SDK/wallet error text. */
function guardCode(error: unknown): SignErrorCode | null {
  if (!(error instanceof Error)) return null;
  switch (error.message) {
    case "SIGNER_MISMATCH": return "signer-mismatch";
    case "UNSUPPORTED_NETWORK": return "unsupported-network";
    case "UNSUPPORTED_SIGNING_FEATURE": return "unsupported-feature";
    case "UNSUPPORTED_TRANSACTION_VERSION": return "unsupported-version";
    default: return null;
  }
}

/**
 * The only module allowed to translate Privy's official Solana wallet objects
 * into the DeBro Direct wallet contract. It never signs silently, never accesses
 * private keys and never sends or confirms a transaction.
 *
 * All wallets, embedded and external, use the documented `useSignTransaction`
 * hook. The hook invokes `ConnectedStandardSolanaWallet.signTransaction` for a
 * `ConnectedStandardSolanaWallet`; bypassing it with a direct method call gains
 * nothing and obscures which response shape the SDK actually produced.
 */
export function useDirectSolanaWallet(): DirectWalletState {
  const { ready, authenticated, user, connectWallet, linkWallet } = usePrivy();
  const { refreshUser } = useUser();
  const { isOpen } = useModalStatus();
  const { wallets, ready: walletsReady } = useWallets();
  const { createWallet } = useCreateWallet();
  const { signTransaction } = useSignTransaction();
  const userId = authenticated ? user?.id : undefined;
  const [preference, setPreference] = useState<{ userId: string; address: string } | null>(null);
  const preferredAddress = preference && preference.userId === userId ? preference.address : null;
  const [attempt, setAttempt] = useState<{ userId: string; status: Provisioning } | null>(null);
  const attempted = attempt && attempt.userId === userId ? attempt.status : null;
  const linked = useMemo(() => linkedSolanaWallets(user), [user]);
  const associated = useMemo(() => {
    const addresses = new Set(linked.map(wallet => wallet.address));
    return wallets.filter(wallet => addresses.has(wallet.address));
  }, [wallets, linked]);

  const candidates = useMemo<readonly WalletCandidate[]>(() => associated.map((wallet) => ({
    address: wallet.address,
    source: wallet.standardWallet?.name ?? "Solana wallet",
    chains: [...(wallet.standardWallet?.chains ?? [])].map(String),
    capabilities: readStandardWalletCapabilities(wallet.standardWallet),
  })), [associated]);

  const byAddress = useMemo(() => new Map<string, ConnectedStandardSolanaWallet>(
    associated.map((wallet) => [wallet.address, wallet]),
  ), [associated]);

  const selected = useMemo(
    () => ready && walletsReady && userId ? selectSolanaWallet(candidates, undefined, preferredAddress).wallet : null,
    [ready, walletsReady, userId, candidates, preferredAddress],
  );
  const selectedAddress = selected?.address;
  if (userId && !preferredAddress && selectedAddress) setPreference({ userId, address: selectedAddress });

  const social = Boolean(user?.email || user?.google);
  const embedded = linked.some(wallet => wallet.walletClientType === "privy");
  const hydrated = ready && walletsReady && (!authenticated || !!userId);
  const canRecover = hydrated && !!userId && social && !selected && !isOpen;
  const canCreate = canRecover && wallets.length === 0 && linked.length === 0;
  const current = useRef<{ userId?: string; canCreate: boolean; selectedAddress?: string } | null>(null);
  useLayoutEffect(() => {
    current.current = { userId, canCreate, selectedAddress };
    return () => { current.current = null; };
  }, [userId, canCreate, selectedAddress]);

  const recover = useCallback(async () => {
    if (!userId || !canRecover) return;
    setAttempt({ userId, status: "creating" });
    let task = provisioning.get(userId);
    if (!task) {
      task = (async (): Promise<Provisioning> => {
        // The provider's linked accounts are authoritative for existence. Refresh
        // before creation, including after a call whose response may have been lost.
        const refreshed = await refreshUser();
        if (refreshed.id !== userId || current.current?.userId !== userId) return "unavailable";
        const existing = linkedSolanaWallets(refreshed);
        if (existing.some(wallet => wallet.walletClientType === "privy")) return "hydrating";
        if (existing.length || !current.current.canCreate) return "unavailable";
        await createWallet(); // Primary Solana wallet only. Privy rejects duplicates.
        return "hydrating";
      })().catch(() => "unavailable");
      provisioning.set(userId, task);
      void task.finally(() => { provisioning.delete(userId); });
    }
    const outcome = await task;
    if (current.current?.userId === userId) setAttempt({ userId, status: outcome });
  }, [userId, canRecover, refreshUser, createWallet]);

  useEffect(() => {
    if (!canCreate || attempted) return;
    const timer = setTimeout(() => void recover(), 0);
    return () => clearTimeout(timer);
  }, [canCreate, attempted, recover]);

  // Ready can precede the connected-wallet list, even for a known embedded
  // wallet. Give the SDK time to hydrate, then expose an account refresh.
  const waitingForWallet = canRecover && (embedded || attempted === "hydrating");
  useEffect(() => {
    if (!userId || !waitingForWallet || attempted === "creating" || attempted === "unavailable") return;
    const timer = setTimeout(() => setAttempt({ userId, status: "unavailable" }), 4_000);
    return () => clearTimeout(timer);
  }, [userId, waitingForWallet, attempted]);

  const sign = useCallback(async (unsigned: Uint8Array, intendedSigner: string): Promise<SignOutcome> => {
    // Fail closed before invoking Privy: the official hook throws when Devnet
    // RPCs are not configured. Keep that failure inline, never a page crash.
    if (!readDevnetRpcConfig().ok) {
      return {
        status: "error", inspection: null, code: "wallet-error",
        message: "Devnet RPC configuration is missing or invalid.",
      };
    }
    if (!userId || current.current?.userId !== userId || !current.current.selectedAddress) {
      return {
        status: "error", inspection: null, code: "wallet-error",
        message: "Connect a Solana wallet first.",
      };
    }
    if (current.current.selectedAddress !== intendedSigner) {
      return { status: "error", inspection: null, code: "signer-mismatch", message: "The signer no longer matches the selected wallet." };
    }
    if (typeof signTransaction !== "function") {
      return {
        status: "error", inspection: null, code: "wallet-error",
        message: "This wallet cannot sign Devnet transactions.",
      };
    }
    // Re-select against the exact signer carried by the prepared transaction.
    const selection = selectSolanaWallet(candidates, intendedSigner, preferredAddress);
    if (!selection.wallet) {
      return {
        status: "error", inspection: null, code: "wallet-error",
        message: "No Solana wallet is connected.",
      };
    }
    const raw = byAddress.get(selection.wallet.address);
    if (!raw) {
      return {
        status: "error", inspection: null, code: "wallet-error",
        message: "The selected wallet is no longer connected.",
      };
    }
    try {
      assertSignerMatches(selection.wallet, intendedSigner);
      assertWalletSupportsDevnet(selection.wallet);
      assertWalletCanSignV0(selection.wallet);
      // Official Privy API for every connected wallet: sign only. The hook
      // forwards to the wallet's solana:signTransaction feature with the exact
      // prepared bytes, selected wallet and Devnet chain. Never sign-and-send.
      const result = await signTransaction({
        transaction: unsigned,
        wallet: raw,
        chain: DIRECT_DEVNET_CHAIN,
      });
      const payload = extractSignedTransaction(result);
      const outcome = await classifySignResult(payload ?? result, unsigned, intendedSigner);
      const diagnostic = outcome.diagnostic ?? (payload === null ? describeWireResponse(result, unsigned) : null);
      logWalletSignDiagnostic(
        outcome.status === "verified" ? "verified" : (outcome.code ?? "wallet-error"),
        diagnostic,
      );
      return outcome;
    } catch (error) {
      const code = guardCode(error);
      if (code) {
        logWalletSignDiagnostic(code, null);
        return { status: "error", inspection: null, code, message: "Signing was blocked by a wallet capability guard." };
      }
      if (isUserRejection(error)) {
        logWalletSignDiagnostic("rejected", null);
        return { status: "rejected", inspection: null, message: "Signature request was rejected or cancelled." };
      }
      // Fixed copy only: raw wallet/SDK error text is diagnostic, never UI copy.
      logWalletSignDiagnostic("wallet-error", null);
      return {
        status: "error",
        inspection: null,
        code: "wallet-error",
        message: "The wallet could not sign this transaction.",
      };
    }
  }, [userId, candidates, preferredAddress, byAddress, signTransaction]);

  return {
    ready: hydrated,
    authenticated,
    availability: selected ? "available" : !hydrated ? "loading" :
      attempted === "creating" || (canCreate && !attempted) ? "creating" :
        attempted === "unavailable" && (canCreate || embedded) ? "unavailable" :
          waitingForWallet ? "loading" : "disconnected",
    wallets: candidates,
    selected,
    retry: () => { if (attempted !== "creating") void recover(); },
    select: next => { if (userId && byAddress.has(next)) setPreference({ userId, address: next }); },
    connect: !linked.length || wallets.length > associated.length ? linkWallet : connectWallet,
    sign,
  };
}
