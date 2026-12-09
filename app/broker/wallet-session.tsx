"use client";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useModalStatus } from "@privy-io/react-auth";
import { useFundWallet } from "@privy-io/react-auth/solana";
import { fundingPreviewRequest, mainnetAssociationFresh, mainnetFundingOptions } from "@/lib/portfolio/funding-preview.mts";
import { associationOptions, associationValidityMs, portfolioOptions, refreshPortfolio, selectedPortfolioOptions } from "@/lib/data/portfolio.mts";
import { selectedAddress, fundsFresh, portfolioDisplayFreshness, formatAtoms, copyAddress } from "@/lib/portfolio/funds-view.mts";
import { getI18n } from "@/lib/i18n/index.mts";
import Button from "@/components/ui/Button";

const currentTime = () => Date.now();
const fundingExitGraceMs = 5_000;
const fundingErrors = {
  "association-request": "wallet.fundingAssociationRequest",
  "association-invalid": "wallet.fundingAssociationInvalid",
  "sdk-funding-disabled": "wallet.fundingProviderUnavailable",
  "sdk-launch": "wallet.fundingError",
} as const;

type Wallet = { address: string; solLamports?: string; usdcTotalAtoms?: string; usdcAvailableAtoms?: string };
type WalletContext = { sessionScope: string; associationState: "loading" | "unavailable" | "verified"; wallets: Wallet[]; selected: Wallet | null; select: (address: string) => void; canCopy: boolean; copySelected: () => Promise<"copied" | "error">; canFund: boolean; openFunding: () => Promise<void>; state: "loading" | "disabled" | "unavailable" | "stale" | "noWallet" | "select" | "fresh" | "cached" };
export const WalletSessionContext = createContext<WalletContext | null>(null);
export const useWalletSession = () => useContext(WalletSessionContext);
export function WalletSession({ children, sessionValid, expiresAt, walletLinkKey, sessionScope }: { children: ReactNode; sessionValid: boolean; expiresAt: number; walletLinkKey: string; sessionScope: string }) {
  const association = useQuery({ ...associationOptions, enabled: sessionValid,
    refetchInterval: associationValidityMs - 10_000, refetchIntervalInBackground: false });
  const queryClient = useQueryClient();
  const linked = useRef(walletLinkKey);
  useEffect(() => {
    if (linked.current === walletLinkKey || !sessionValid) return;
    linked.current = walletLinkKey;
    void queryClient.invalidateQueries({ queryKey: associationOptions.queryKey }, { cancelRefetch: false });
  }, [queryClient, sessionValid, walletLinkKey]);
  const addresses = association.data?.associatedWallets;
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
  const mainnet = process.env.NEXT_PUBLIC_DEBRO_CANARY === "true";
  const associatedAt = association.data?.associationVerifiedAt;
  const associationFreshAt = useCallback((time: number) => sessionValid && Number.isFinite(expiresAt) && expiresAt * 1000 > time &&
    !association.isError && (mainnet ? mainnetAssociationFresh(association.data, sessionScope, time) :
      associatedAt !== undefined && time >= associatedAt && time - associatedAt < associationValidityMs),
  [sessionValid, expiresAt, mainnet, association.data, association.isError, sessionScope, associatedAt]);
  // A recheck can arrive between clock ticks. Evaluate it at least as late as
  // the client received it so valid new evidence does not close the dialog.
  const associationTime = Math.max(now, association.dataUpdatedAt || 0);
  const associationFresh = associationFreshAt(associationTime);
  const address = associationFresh ? selectedAddress((addresses ?? []).map(address => ({ address })), preference) : null;
  const portfolioWallet = mainnet ? address ?? undefined : undefined;
  const portfolio = selectedPortfolioOptions(portfolioWallet);
  const portfolioEnabled = sessionValid && (!mainnet || associationFresh);
  const query = useQuery({ ...portfolio, enabled: portfolioEnabled });
  const wallets = (addresses ?? []).map(address => ({ address, ...query.data?.walletBalances?.find(item => item.address === address) }));
  const selected = wallets.find(wallet => wallet.address === address) ?? null;
  const snapshot = mainnet && !associationFresh ? undefined : query.data;
  const indexedAt = snapshot?.fundsIndexedAt === undefined ? snapshot?.indexedAt : snapshot.fundsIndexedAt;
  const observedAt = indexedAt;
  const balanceFreshness = snapshot && portfolioDisplayFreshness(snapshot.fundsFetchedAt ?? snapshot.fetchedAt,
    observedAt, now, query.isError || snapshot.fundsStatus === "stale");
  const canCopy = associationFresh && selected !== null;
  const state = !snapshot ? query.isError ? "unavailable" : "loading"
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
  const launchState = useRef({ address, sessionValid, expiresAt, walletLinkKey, sessionScope });
  useEffect(() => { launchState.current = { address, sessionValid, expiresAt, walletLinkKey, sessionScope }; },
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
  if (association.data && preference && !wallets.some(wallet => wallet.address === preference)) setPreference(null);
  const select = (value: string) => {
    if (value !== address && associationFreshAt(currentTime()) && wallets.some(wallet => wallet.address === value)) {
      setPreference(value);
      launchState.current = { ...launchState.current, address: value };
      void refreshPortfolio(queryClient, mainnet ? value : undefined).catch(() => undefined);
    }
  };
  const copySelected = async () => {
    if (!selected || !associationFreshAt(currentTime())) return "error" as const;
    return copyAddress(navigator.clipboard, selected.address);
  };
  const fundingRequest = (time: number) => !associationFresh || balanceFreshness !== "fresh" || snapshot?.fundsStatus === "unavailable" ||
    snapshot?.fundsStatus === "disabled" || process.env.NEXT_PUBLIC_DEBRO_CANARY === "true" ? null : fundingPreviewRequest({
    mode: process.env.NODE_ENV, flag: process.env.NEXT_PUBLIC_PRIVY_FUNDING_PREVIEW,
    hostname: typeof window === "undefined" ? "" : window.location.hostname,
    sessionValid, expiresAt, selected: selected?.address ?? null,
    associatedWallets: association.data?.associatedWallets, fetchedAt: query.data?.fetchedAt, failed: query.isError, now: time,
  });
  const canFundMainnet = (time: number) => mainnet && associationFreshAt(time) &&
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
  const associationState = associationFresh ? "verified" : association.isError || association.data ? "unavailable" : "loading";
  const wallet = { sessionScope, associationState, wallets, selected, select, canCopy, copySelected, canFund, openFunding, state } satisfies WalletContext;
  return <WalletSessionContext value={wallet}>
    {children}
    {fundingError && <p className="wallet-funding-error" role="alert">{getI18n().t(fundingErrors[fundingError])}</p>}
  </WalletSessionContext>;
}

function WalletBalance({ wallet }: { wallet: WalletContext }) {
  const { t } = getI18n();
  const canary = process.env.NEXT_PUBLIC_DEBRO_CANARY === "true";
  const messages = { loading: "wallet.loading", disabled: "broker.portfolio.readsDisabled", unavailable: "wallet.unavailable", stale: "wallet.stale", noWallet: "wallet.noWallet", select: "wallet.selectPrompt" } as const;
  const { state, selected } = wallet;
  const hasBalance = state === "fresh" || state === "cached" || state === "stale";
  const usdcLabel = canary ? "wallet.usdcBalance" : state === "cached" ? "wallet.cachedUsdc" : "wallet.usdcAvailable";
  return <><p className="wallet-funds__label">{t(canary ? "wallet.selectedFundsMainnet" : "wallet.selectedFunds")}</p>
    {hasBalance && selected?.usdcAvailableAtoms !== undefined && selected.solLamports !== undefined ? <>
      <p>{t(usdcLabel)}: <strong>{formatAtoms(selected.usdcAvailableAtoms, 6)} USDC</strong></p>
      <p>{t("wallet.sol")}: <strong>{formatAtoms(selected.solLamports, 9)} SOL</strong></p>
      <p className="wallet-funds__note" role={state === "stale" ? "status" : undefined}>{t(state === "stale" ? "wallet.stale" : canary ? "wallet.indexedBalance" : "wallet.readOnly")}</p>
    </> : <p role="status">{t(messages[state === "fresh" || state === "cached" ? "unavailable" : state])}</p>}
  </>;
}

export function WalletFunds() {
  const wallet = useWalletSession();
  const { t } = getI18n();
  if (!wallet) return null;
  return <div className="wallet-funds">
    <WalletBalance wallet={wallet} />
    <Button variant="secondary" size="sm" disabled={!wallet.canFund} title={!wallet.canFund ? t("wallet.depositUnavailable") : undefined} onClick={() => void wallet.openFunding()}>{t("wallet.deposit.title")}</Button>
  </div>;
}
