"use client";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useModalStatus, usePrivy, type WalletWithMetadata } from "@privy-io/react-auth";
import { useFundWallet, useWallets } from "@privy-io/react-auth/solana";
import { fundingPreviewRequest, mainnetAssociationFresh, mainnetFundingOptions } from "@/lib/portfolio/funding-preview.mts";
import { amountWithin, supportsMainnet, withdrawAssets, withdrawAssociationValid } from "@/lib/portfolio/transfer-preview.mts";
import { privateJson } from "@/lib/data/queries.mts";
import { associationOptions, associationValidityMs, portfolioOptions, portfolioRefreshOptions, refreshPortfolio, selectedPortfolioOptions } from "@/lib/data/portfolio.mts";
import { selectedAddress, fundsFresh, portfolioDisplayFreshness, formatAtoms, copyAddress } from "@/lib/portfolio/funds-view.mts";
import type { Portfolio } from "@/lib/portfolio/holdings.mts";
import { getI18n } from "@/lib/i18n/index.mts";
import Button from "@/components/ui/Button";
import TransferDialog from "./transfer-dialog";
import { useDevelopmentMainnetReads } from "@/app/auth/chain";

function initialWalletPreference(
  wallets: readonly string[], embedded: readonly string[], preference: string | null,
) {
  // Retain an invalidated choice so a later association change cannot pick
  // a different wallet on the user's behalf.
  if (preference !== null) return preference;
  if (wallets.length === 1) return wallets[0];
  const candidates = wallets.filter(wallet => embedded.includes(wallet));
  return candidates.length === 1 ? candidates[0] : null;
}

const currentTime = () => Date.now();
const fundingExitGraceMs = 5_000;
const fundingErrors = {
  "association-request": "wallet.fundingAssociationRequest",
  "association-invalid": "wallet.fundingAssociationInvalid",
  "sdk-funding-disabled": "wallet.fundingProviderUnavailable",
  "sdk-launch": "wallet.fundingError",
} as const;
const withdrawErrors = {
  "association-request": "wallet.withdrawAssociationRequest",
  "association-invalid": "wallet.withdrawAssociationInvalid",
  "balances-unavailable": "wallet.withdrawBalancesUnavailable",
  "pending-orders": "wallet.withdrawPendingOrder",
  "capacity-unavailable": "wallet.withdrawProviderUnavailable",
} as const;
type WithdrawLaunch = { address: string; walletLinkKey: string; sessionScope: string; walletId: string | null };

type Wallet = { address: string; solLamports?: string; usdcTotalAtoms?: string; usdcAvailableAtoms?: string };
type WalletContext = { sessionScope: string; associationState: "loading" | "unavailable" | "verified"; wallets: Wallet[]; selected: Wallet | null; select: (address: string) => void; canCopy: boolean; copySelected: () => Promise<"copied" | "error">; canFund: boolean; openFunding: () => Promise<void>; canWithdraw: boolean; openWithdraw: () => Promise<void>; state: "loading" | "disabled" | "unavailable" | "stale" | "noWallet" | "select" | "fresh" | "cached" };
export const WalletSessionContext = createContext<WalletContext | null>(null);
export const useWalletSession = () => useContext(WalletSessionContext);
export function WalletSession({ children, sessionValid, expiresAt, walletLinkKey, sessionScope }: { children: ReactNode; sessionValid: boolean; expiresAt: number; walletLinkKey: string; sessionScope: string }) {
  const association = useQuery({ ...associationOptions, enabled: sessionValid,
    refetchInterval: associationValidityMs - 10_000, refetchIntervalInBackground: false });
  const queryClient = useQueryClient();
  const { user, connectWallet } = usePrivy();
  const { wallets: standardWallets } = useWallets();
  const linked = useRef(walletLinkKey);
  useEffect(() => {
    if (linked.current === walletLinkKey || !sessionValid) return;
    linked.current = walletLinkKey;
    void queryClient.invalidateQueries({ queryKey: associationOptions.queryKey }, { cancelRefetch: false });
  }, [queryClient, sessionValid, walletLinkKey]);
  const mainnetReads = useDevelopmentMainnetReads();
  const addresses = mainnetReads
    ? sessionValid && !association.isError && association.data?.network === "mainnet" &&
      association.data.sessionScope === sessionScope ? Array.from(new Set(association.data.associatedWallets)).filter(wallet => walletLinkKey.split(",").includes(wallet)) : undefined
    : association.data?.associatedWallets;
  const verifiedWalletSet = addresses && [...addresses].sort().join(",");
  const previousWalletSet = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!sessionValid || verifiedWalletSet === undefined) return;
    const previous = previousWalletSet.current;
    previousWalletSet.current = verifiedWalletSet;
    if (previous !== undefined && previous !== verifiedWalletSet) {
      void queryClient.resetQueries({ queryKey: portfolioOptions.queryKey });
    }
  }, [queryClient, sessionValid, verifiedWalletSet]);
  useEffect(() => {
    const revalidate = () => {
      if (sessionValid && document.visibilityState === "visible") void queryClient.fetchQuery(associationOptions).catch(() => undefined);
    };
    document.addEventListener("visibilitychange", revalidate);
    return () => document.removeEventListener("visibilitychange", revalidate);
  }, [queryClient, sessionValid]);
  const [fundingError, setFundingError] = useState<keyof typeof fundingErrors | null>(null);
  const [preference, setPreference] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const timer = window.setInterval(() => setNow(Date.now()), 1000); const update = () => setNow(Date.now()); window.addEventListener("focus", update); return () => { clearInterval(timer); window.removeEventListener("focus", update); }; }, []);
  const mainnet = mainnetReads || process.env.NEXT_PUBLIC_DEBRO_CANARY === "true";
  const associatedAt = association.data?.associationVerifiedAt;
  const associationFreshAt = useCallback((time: number) => sessionValid && Number.isFinite(expiresAt) && expiresAt * 1000 > time &&
    !association.isError && (mainnet ? mainnetAssociationFresh(association.data, sessionScope, time) :
      associatedAt !== undefined && time >= associatedAt && time - associatedAt < associationValidityMs),
  [sessionValid, expiresAt, mainnet, association.data, association.isError, sessionScope, associatedAt]);
  // A recheck can arrive between clock ticks. Evaluate it at least as late as
  // the client received it so valid new evidence does not close the dialog.
  const associationTime = Math.max(now, association.dataUpdatedAt || 0);
  const associationFresh = associationFreshAt(associationTime);
  const preferenceKey = mainnetReads && sessionValid && user ? `debro:development:wallet:${user.id}` : null;
  const [storedChoice, setStoredChoice] = useState<{ key: string; scope: string; address: string | null }>();
  useEffect(() => {
    if (!preferenceKey) return;
    let address = null;
    try { address = window.localStorage.getItem(preferenceKey); } catch { /* Storage may be blocked. */ }
    // Storage is read only after hydration and only for the current user.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setStoredChoice({ key: preferenceKey, scope: sessionScope, address });
  }, [preferenceKey, sessionScope]);
  const choice = preferenceKey && storedChoice?.key === preferenceKey && storedChoice.scope === sessionScope
    ? storedChoice : undefined;
  const embedded = user?.linkedAccounts?.flatMap(account => account.type === "wallet" &&
    account.chainType === "solana" && account.connectorType === "embedded" &&
    (account.walletClientType === "privy" || account.walletClientType === "privy-v2") ? [account.address] : []) ?? [];
  const initialChoice = choice && addresses && (associationFresh || choice.address !== null)
    ? initialWalletPreference(addresses, embedded, choice.address) : undefined;
  if (choice && typeof initialChoice === "string" && choice.address !== initialChoice) {
    setStoredChoice({ ...choice, address: initialChoice });
  }
  useEffect(() => {
    if (!choice?.address) return;
    try { window.localStorage.setItem(choice.key, choice.address); } catch { /* Selection still works in memory. */ }
  }, [choice]);
  const selectionReady = initialChoice !== undefined;
  const address = mainnetReads ? initialChoice && addresses?.includes(initialChoice) ? initialChoice : null
    : selectedAddress((addresses ?? []).map(address => ({ address })), preference);
  const portfolioWallet = mainnet ? address ?? undefined : undefined;
  const portfolio = selectedPortfolioOptions(portfolioWallet);
  // Reading is authorized by the server-verified session and the server
  // re-checks wallet association on every request. Association freshness still
  // gates every action; it no longer discards the last read on ordinary aging.
  // Development Mainnet opens a portfolio query only after resolving a wallet.
  const portfolioEnabled = sessionValid && (mainnetReads ? address !== null : !mainnet || address !== null || addresses !== undefined);
  const query = useQuery({ ...portfolio, ...portfolioRefreshOptions(mainnet && address !== null), enabled: portfolioEnabled });
  const wallets = (addresses ?? []).map(address => ({ address, ...query.data?.walletBalances?.find(item => item.address === address) }));
  const selected = wallets.find(wallet => wallet.address === address) ?? null;
  const snapshot = mainnetReads && address === null ? undefined : query.data;
  const indexedAt = snapshot?.fundsIndexedAt === undefined ? snapshot?.indexedAt : snapshot.fundsIndexedAt;
  const observedAt = indexedAt;
  const balanceFreshness = snapshot && portfolioDisplayFreshness(snapshot.fundsFetchedAt ?? snapshot.fetchedAt,
    observedAt, now, query.isError || snapshot.fundsStatus === "stale");
  const canCopy = associationFresh && selected !== null;
  const state = !snapshot ? (portfolioEnabled && query.isError) || mainnetReads && association.isError ? "unavailable" :
    mainnetReads && selectionReady && !address ? (addresses?.length ? "select" : "noWallet") : "loading"
    : snapshot.fundsStatus === "disabled" ? fundsFresh(snapshot.fetchedAt, now, query.isError) ? "disabled" : "unavailable"
    : snapshot.walletCount === 0 ? "noWallet"
    : !selected ? "select"
    : snapshot.fundsStatus === "unavailable" ? "unavailable"
    : !associationFresh || balanceFreshness === "stale" ? "stale"
    : selected.solLamports === undefined || selected.usdcAvailableAtoms === undefined ? "unavailable"
    : balanceFreshness ?? "unavailable";
  const launching = useRef<{ address: string; walletLinkKey: string; sessionScope: string; mainnet: boolean } | null>(null);
  const openingFunding = useRef(false);
  const releaseTimer = useRef<number | undefined>(undefined);
  const mounted = useRef(true);
  const { isOpen: privyModalOpen } = useModalStatus();
  const fundingModalSeenOpen = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (releaseTimer.current !== undefined) {
        window.clearTimeout(releaseTimer.current);
        releaseTimer.current = undefined;
      }
    };
  }, []);
  useEffect(() => {
    if (!launching.current) {
      fundingModalSeenOpen.current = false;
      return;
    }
    if (privyModalOpen) {
      fundingModalSeenOpen.current = true;
      if (releaseTimer.current !== undefined) {
        window.clearTimeout(releaseTimer.current);
        releaseTimer.current = undefined;
      }
      return;
    }
    if (!fundingModalSeenOpen.current || releaseTimer.current !== undefined) return;
    // The provider awaits a balance read before emitting its exit event, so
    // keep the launch latched briefly after the modal closes.
    releaseTimer.current = window.setTimeout(() => {
      releaseTimer.current = undefined;
      if (!launching.current) return;
      launching.current = null;
      openingFunding.current = false;
      fundingModalSeenOpen.current = false;
    }, fundingExitGraceMs);
  }, [privyModalOpen]);
  const launchState = useRef({ address, sessionValid, expiresAt, walletLinkKey, sessionScope, walletId: null as string | null });
  useEffect(() => { launchState.current = { ...launchState.current, address, sessionValid, expiresAt, walletLinkKey, sessionScope }; },
    [address, sessionValid, expiresAt, walletLinkKey, sessionScope]);
  // Exit is not proof of deposit. Ignore callbacks that do not belong to the
  // active launch, refresh once for the launch that is still bound to the
  // current verified session and wallet.
  const onUserExited = useCallback((params: { address: string; chain: string; fundingMethod?: string | null }) => {
    if (!mounted.current) return;
    const launch = launching.current;
    if (!launch) return;
    const expectedChain = launch.mainnet ? "solana:mainnet" : "solana:devnet";
    if (params.address !== launch.address || params.chain !== expectedChain) return;
    if (releaseTimer.current !== undefined) {
      window.clearTimeout(releaseTimer.current);
      releaseTimer.current = undefined;
    }
    launching.current = null;
    openingFunding.current = false;
    fundingModalSeenOpen.current = false;
    if (params.fundingMethod === null) return;
    const current = launchState.current;
    if (launch.walletLinkKey !== current.walletLinkKey ||
        launch.sessionScope !== current.sessionScope || current.address !== launch.address ||
        !current.sessionValid || !associationFreshAt(currentTime()) ||
        !association.data?.associatedWallets.includes(launch.address)) return;
    if (mainnet) {
      if (association.data?.network !== "mainnet" || !association.data.mainnetFunding) return;
    } else if (association.data?.network === "mainnet") return;
    void refreshPortfolio(queryClient, mainnet ? launch.address : undefined).catch(() => undefined);
  }, [association.data, associationFreshAt, mainnet, queryClient]);
  const fundingCallbacks = useMemo(() => ({ onUserExited }), [onUserExited]);
  const { fundWallet } = useFundWallet(fundingCallbacks);

  // Transfers: every associated source wallet is eligible. Embedded wallets
  // keep Privy's transfer action for supported assets; external wallets and
  // Token-2022 assets use a connected standard wallet and a reviewed packet.
  const [withdrawError, setWithdrawError] = useState<keyof typeof withdrawErrors | null>(null);
  const [withdraw, setWithdraw] = useState<WithdrawLaunch | null>(null);
  const openingWithdraw = useRef(false);
  const withdrawWallet = selected ? user?.linkedAccounts?.find((account): account is WalletWithMetadata =>
    account.type === "wallet" && "chainType" in account && account.chainType === "solana" &&
    account.address === selected.address && (account.walletClientType === "privy" || account.walletClientType === "privy-v2") &&
    typeof account.id === "string" && account.id.length > 0 && account.userCanSign !== false) : undefined;
  const withdrawWalletId = withdrawWallet?.id ?? null;
  useEffect(() => { launchState.current = { ...launchState.current, walletId: withdrawWalletId }; }, [withdrawWalletId]);
  // Exact current address and Mainnet capability, never wallet brand.
  const connectedWallet = selected === null ? null :
    standardWallets.find(item => item.address === selected.address &&
      supportsMainnet([...(item.standardWallet.chains ?? [])].map(String))) ?? null;
  const canWithdrawAt = (time: number) => mainnet && !mainnetReads && associationFreshAt(time) &&
    association.data?.network === "mainnet" && association.data.mainnetWithdraw === true &&
    selected !== null;
  const canWithdraw = canWithdrawAt(associationTime);
  const withdrawAssetList = withdrawAssets({ solLamports: selected?.solLamports, usdcAvailableAtoms: selected?.usdcAvailableAtoms,
    positions: snapshot?.positionsStatus === "fresh" ? snapshot.positions : undefined, now: associationTime });
  // A launch that no longer matches the live session or selected wallet is not
  // rendered; the next open attempt discards it. No state is written in an effect.
  const withdrawCurrent = withdraw !== null && sessionValid && walletLinkKey === withdraw.walletLinkKey &&
    sessionScope === withdraw.sessionScope && selected?.address === withdraw.address;
  const activeWithdraw = withdrawCurrent ? withdraw : null;
  const openWithdraw = async () => {
    if (!mounted.current || openingWithdraw.current) return;
    if (withdraw) { if (withdrawCurrent) return; setWithdraw(null); }
    const time = currentTime();
    const walletId = withdrawWalletId;
    if (!selected || !canWithdrawAt(time)) return;
    openingWithdraw.current = true;
    setWithdrawError(null);
    try {
      let verified;
      try {
        verified = await queryClient.fetchQuery({ ...associationOptions, staleTime: 0 });
      } catch {
        if (mounted.current) setWithdrawError("association-request");
        return;
      }
      const current = launchState.current;
      if (!mounted.current || current.address !== selected.address || !current.sessionValid ||
          current.walletLinkKey !== walletLinkKey || current.sessionScope !== sessionScope) return;
      const refreshedAt = currentTime();
      if (!Number.isFinite(current.expiresAt) || current.expiresAt * 1000 <= refreshedAt ||
          !withdrawAssociationValid(verified, sessionScope, refreshedAt) ||
          !Array.isArray(verified.associatedWallets) || !verified.associatedWallets.includes(selected.address)) {
        if (mounted.current) setWithdrawError("association-invalid");
        return;
      }
      let fresh;
      try {
        fresh = await queryClient.fetchQuery({ ...selectedPortfolioOptions(selected.address), staleTime: 0 });
      } catch {
        if (mounted.current) setWithdrawError("balances-unavailable");
        return;
      }
      if (!mounted.current || launchState.current.address !== selected.address || launchState.current.sessionScope !== sessionScope ||
          launchState.current.walletLinkKey !== walletLinkKey || !launchState.current.sessionValid) return;
      if (!fresh.walletBalances?.some(item => item.address === selected.address) || fresh.fundsStatus !== "fresh") {
        if (mounted.current) setWithdrawError("balances-unavailable");
        return;
      }
      let capacity: { pendingOrders?: unknown } | undefined;
      try {
        capacity = await privateJson(`/api/trading/transfer-capacity?wallet=${encodeURIComponent(selected.address)}`,
          AbortSignal.timeout(15_000));
      } catch {
        if (mounted.current) setWithdrawError("capacity-unavailable");
        return;
      }
      if (!mounted.current || launchState.current.address !== selected.address || launchState.current.sessionScope !== sessionScope ||
          launchState.current.walletLinkKey !== walletLinkKey || !launchState.current.sessionValid ||
          !Number.isFinite(launchState.current.expiresAt) || launchState.current.expiresAt * 1000 <= currentTime()) return;
      if (capacity?.pendingOrders !== false) {
        setWithdrawError(capacity?.pendingOrders === true ? "pending-orders" : "capacity-unavailable");
        return;
      }
      if (!mounted.current || launchState.current.address !== selected.address || launchState.current.walletId !== walletId ||
          launchState.current.sessionScope !== sessionScope || launchState.current.walletLinkKey !== walletLinkKey ||
          !launchState.current.sessionValid || !Number.isFinite(launchState.current.expiresAt) ||
          launchState.current.expiresAt * 1000 <= currentTime()) return;
      setWithdraw({ address: selected.address, walletLinkKey, sessionScope, walletId });
    } finally {
      openingWithdraw.current = false;
    }
  };
  // Immediately before Privy is invoked: re-verify the session/association,
  // re-read the verified available balance and re-check trading reservations.
  const recheckTransfer = useCallback(async (input: { key: string; atoms: string }):
    Promise<"ok" | "session" | "wallet" | "balance" | "busy" | "unavailable"> => {
    const launch = withdraw;
    if (!launch) return "session";
    const launched = { address: launch.address, walletId: launch.walletId };
    const matches = () => {
      const live = launchState.current;
      return live.address === launched.address && live.walletId === launched.walletId &&
        live.sessionValid && live.walletLinkKey === walletLinkKey && live.sessionScope === sessionScope &&
        Number.isFinite(live.expiresAt) && live.expiresAt * 1000 > currentTime();
    };
    let verified;
    try {
      verified = await queryClient.fetchQuery({ ...associationOptions, staleTime: 0 });
    } catch {
      return "session";
    }
    if (!matches()) return "session";
    if (!withdrawAssociationValid(verified, sessionScope, currentTime()) ||
        !Array.isArray(verified.associatedWallets) || !verified.associatedWallets.includes(launch.address)) return "wallet";
    let fresh;
    try {
      fresh = await queryClient.fetchQuery({ ...selectedPortfolioOptions(launch.address), staleTime: 0 });
    } catch {
      return "unavailable";
    }
    if (!matches()) return "session";
    const balances = fresh.walletBalances?.find(item => item.address === launch.address);
    // Retained evidence can be marked stale after a failed refresh; stale
    // balances are not a verified basis for an outgoing transfer.
    if (!balances || fresh.fundsStatus !== "fresh") return "unavailable";
    const available = withdrawAssets({ solLamports: balances.solLamports, usdcAvailableAtoms: balances.usdcAvailableAtoms,
      positions: fresh.positionsStatus === "fresh" ? fresh.positions : undefined, now: currentTime() }).find(item => item.key === input.key);
    if (!available || !amountWithin(input.atoms, available.availableAtoms)) return "balance";
    try {
      const capacity: { pendingOrders?: unknown } = await privateJson(
        `/api/trading/transfer-capacity?wallet=${encodeURIComponent(launch.address)}`, AbortSignal.timeout(15_000));
      if (!matches()) return "session";
      if (capacity?.pendingOrders === true) return "busy";
      return capacity?.pendingOrders === false ? "ok" : "unavailable";
    } catch {
      return "unavailable";
    }
  }, [queryClient, walletLinkKey, sessionScope, withdraw]);
  const launchIsCurrent = (launch: WithdrawLaunch) => {
    const current = launchState.current;
    return launch.walletLinkKey === current.walletLinkKey && launch.sessionScope === current.sessionScope &&
      current.address === launch.address && current.sessionValid && associationFreshAt(currentTime()) &&
      association.data?.network === "mainnet" && association.data.mainnetWithdraw === true &&
      association.data.associatedWallets.includes(launch.address);
  };
  // One scoped refresh plus a bounded catch-up while the finalized indexer
  // catches the confirmed transfer. Never an unbounded retry loop.
  const settleTransfer = useCallback((launch: WithdrawLaunch, input: { key: string; atoms: string }) => {
    void (async () => {
      const queryKey = selectedPortfolioOptions(launch.address).queryKey;
      const before = cachedAssetAtoms(queryClient.getQueryData(queryKey), launch.address, input.key);
      for (let attempt = 0; attempt < 3; attempt++) {
        let next;
        try { next = await refreshPortfolio(queryClient, launch.address); } catch { return; }
        const after = cachedAssetAtoms(next, launch.address, input.key);
        // The position may disappear entirely; that is a settled decrease too.
        if (before === null || after === null || after <= before - BigInt(input.atoms)) return;
        if (attempt < 2) await new Promise(resolve => window.setTimeout(resolve, 2_000 * 2 ** attempt));
      }
    })();
  }, [queryClient]);
  const exitWithdraw = (launch: WithdrawLaunch, outcome: { refreshPortfolio: boolean }) => {
    setWithdraw(current => current === launch ? null : current);
    setWithdrawError(null);
    if (!outcome.refreshPortfolio || !launchIsCurrent(launch)) return;
    // A submitted-but-unresolved attempt may have moved funds.
    void refreshPortfolio(queryClient, launch.address).catch(() => undefined);
  };

  if (!mainnetReads && addresses && preference && !addresses.includes(preference)) setPreference(null);
  const select = (value: string) => {
    setWithdrawError(null);
    setWithdraw(null);
    if ((!mainnetReads || choice) && value !== address && associationFreshAt(currentTime()) && wallets.some(wallet => wallet.address === value)) {
      if (mainnetReads && address) void queryClient.cancelQueries({ queryKey: selectedPortfolioOptions(address).queryKey, exact: true });
      if (mainnetReads && choice) setStoredChoice({ ...choice, address: value });
      else setPreference(value);
      launchState.current = { ...launchState.current, address: value };
      if (!mainnetReads) void refreshPortfolio(queryClient, mainnet ? value : undefined).catch(() => undefined);
    }
  };
  const copySelected = async () => {
    if (!selected || !associationFreshAt(currentTime())) return "error" as const;
    return copyAddress(navigator.clipboard, selected.address);
  };
  const fundingRequest = (time: number) => !associationFresh || balanceFreshness !== "fresh" || snapshot?.fundsStatus === "unavailable" ||
    snapshot?.fundsStatus === "disabled" || mainnet ? null : fundingPreviewRequest({
    mode: process.env.NODE_ENV, flag: process.env.NEXT_PUBLIC_PRIVY_FUNDING_PREVIEW,
    hostname: typeof window === "undefined" ? "" : window.location.hostname,
    sessionValid, expiresAt, selected: selected?.address ?? null,
    associatedWallets: association.data?.associatedWallets, fetchedAt: query.data?.fetchedAt, failed: query.isError, now: time,
  });
  const canFundMainnet = (time: number) => mainnet && !mainnetReads && associationFreshAt(time) &&
    association.data?.network === "mainnet" && association.data.mainnetFunding && selected !== null;
  const canFund = mainnet ? canFundMainnet(associationTime) : fundingRequest(now) !== null;
  const openFunding = async () => {
    if (!mounted.current || openingFunding.current) return;
    const time = currentTime();
    const launchFailed = (code: keyof typeof fundingErrors) => {
      openingFunding.current = false;
      launching.current = null;
      if (mounted.current) {
        console.warn("[deposit-funding]", code);
        setFundingError(code);
      }
    };
    let request;
    if (mainnet) {
      if (!selected || !canFundMainnet(time)) return;
      openingFunding.current = true;
      setFundingError(null);
      let verified;
      try {
        verified = await queryClient.fetchQuery({ ...associationOptions, staleTime: 0 });
      } catch {
        launchFailed("association-request");
        return;
      }
      const current = launchState.current;
      if (!mounted.current || current.address !== selected.address || !current.sessionValid ||
          current.walletLinkKey !== walletLinkKey || current.sessionScope !== sessionScope) {
        openingFunding.current = false;
        return;
      }
      const refreshedAt = currentTime();
      if (!Number.isFinite(current.expiresAt) || current.expiresAt * 1000 <= refreshedAt ||
          !mainnetAssociationFresh(verified, sessionScope, refreshedAt) || !verified.mainnetFunding ||
          !Array.isArray(verified.associatedWallets) || !verified.associatedWallets.includes(selected.address)) {
        launchFailed("association-invalid");
        return;
      }
      request = { address: selected.address, options: mainnetFundingOptions };
    } else {
      request = fundingRequest(time);
      if (!request || !selected || !associationFreshAt(time) ||
          !association.data?.associatedWallets.includes(selected.address) ||
          launchState.current.address !== selected.address) return;
      openingFunding.current = true;
      setFundingError(null);
    }
    launching.current = { address: request.address, walletLinkKey, sessionScope, mainnet };
    if (privyModalOpen) fundingModalSeenOpen.current = true;
    try {
      await fundWallet(request);
    } catch (error) {
      // Privy 3.52.1 uses this fixed error when no Solana funding methods are configured.
      launchFailed(error instanceof Error && error.message === "Wallet funding is not enabled"
        ? "sdk-funding-disabled" : "sdk-launch");
    }
  };
  const associationState = associationFresh ? mainnetReads && !choice ? "loading" : "verified" : association.isError || association.data ? "unavailable" : "loading";
  const wallet = { sessionScope, associationState, wallets, selected, select, canCopy, copySelected, canFund, openFunding, canWithdraw, openWithdraw, state } satisfies WalletContext;
  return <WalletSessionContext value={wallet}>
    {children}
    {activeWithdraw && <TransferDialog address={activeWithdraw.address} walletId={activeWithdraw.walletId}
      connectedWallet={connectedWallet} reconnect={() => void connectWallet()}
      assets={withdrawAssetList} recheck={recheckTransfer}
      onSettled={input => settleTransfer(activeWithdraw, input)}
      onExit={outcome => exitWithdraw(activeWithdraw, outcome)} />}
    {fundingError && <p className="wallet-funding-error" role="alert">{getI18n().t(fundingErrors[fundingError])}</p>}
    {withdrawError && <p className="wallet-funding-error" role="alert">{getI18n().t(withdrawErrors[withdrawError])}</p>}
  </WalletSessionContext>;
}

/** Cached available atoms for one selected-wallet asset; null when evidence is not fresh. */
function cachedAssetAtoms(data: Portfolio | undefined, wallet: string, key: string): bigint | null {
  if (!data) return null;
  if (key === "sol" || key === "usdc") {
    if (data.fundsStatus !== "fresh") return null;
    const balance = data.walletBalances?.find(item => item.address === wallet);
    return balance ? BigInt(key === "sol" ? balance.solLamports : balance.usdcAvailableAtoms) : null;
  }
  if (data.positionsStatus !== "fresh") return null;
  const position = data.positions.find(item => item.asset.mint === key);
  return position ? BigInt(position.rawAmount) : BigInt(0);
}

function WalletBalance({ wallet }: { wallet: WalletContext }) {
  const { t } = getI18n();
  const canary = process.env.NEXT_PUBLIC_DEBRO_CANARY === "true";
  const messages = { loading: "wallet.loading", disabled: "broker.portfolio.readsDisabled", unavailable: "wallet.unavailable", stale: "wallet.stale", noWallet: "wallet.noWallet", select: "wallet.selectPrompt" } as const;
  const { state, selected } = wallet;
  const hasBalance = state === "fresh" || state === "cached" || state === "stale";
  const usdcLabel = canary ? "wallet.usdcBalance" : state === "cached" ? "wallet.cachedUsdc" : "wallet.usdcAvailable";
  return <><p className="wallet-funds__label">{t("wallet.balances")}</p>
    {hasBalance && selected?.usdcAvailableAtoms !== undefined && selected.solLamports !== undefined ? <>
      <p>{t(usdcLabel)}: <strong>{formatAtoms(selected.usdcAvailableAtoms, 6)} USDC</strong></p>
      <p>{t("wallet.sol")}: <strong>{formatAtoms(selected.solLamports, 9)} SOL</strong></p>
      {state === "stale" && <p className="wallet-funds__note" role="status">{t("wallet.stale")}</p>}
    </> : <p role="status">{t(messages[state === "fresh" || state === "cached" ? "unavailable" : state])}</p>}
  </>;
}

export function WalletFunds() {
  const wallet = useWalletSession();
  const { t } = getI18n();
  if (!wallet) return null;
  return <div className="wallet-funds">
    <WalletBalance wallet={wallet} />
    <div className="wallet-funds__actions">
      <Button variant="secondary" size="sm" disabled={!wallet.canFund} title={!wallet.canFund ? t("wallet.depositUnavailable") : undefined} onClick={() => void wallet.openFunding()}>{t("wallet.deposit.title")}</Button>
      <Button variant="secondary" size="sm" disabled={!wallet.canWithdraw} title={!wallet.canWithdraw ? t("wallet.withdrawUnavailable") : undefined}
        onClick={event => {
          event.currentTarget.focus();
          void wallet.openWithdraw();
        }}>{t("wallet.withdraw.title")}</Button>
    </div>
  </div>;
}
