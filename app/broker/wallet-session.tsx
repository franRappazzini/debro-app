"use client";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useFundWallet } from "@privy-io/react-auth/solana";
import { fundingPreviewRequest } from "@/lib/portfolio/funding-preview.mts";
import { associationOptions, associationValidityMs, portfolioOptions, refreshPortfolio, selectedPortfolioOptions } from "@/lib/data/portfolio.mts";
import { selectedAddress, fundsFresh, portfolioDisplayFreshness, formatAtoms, copyAddress } from "@/lib/portfolio/funds-view.mts";
import { getI18n } from "@/lib/i18n/index.mts";
import DepositDialog from "./deposit-dialog";
import Button from "@/components/ui/Button";

const currentTime = () => Date.now();

type Wallet = { address: string; solLamports?: string; usdcTotalAtoms?: string; usdcAvailableAtoms?: string };
type WalletContext = { wallets: Wallet[]; selected: Wallet | null; select: (address: string) => void; canCopy: boolean; copySelected: () => Promise<"copied" | "error">; canFund: boolean; openFunding: () => Promise<void>; state: "loading" | "disabled" | "unavailable" | "stale" | "noWallet" | "select" | "fresh" | "cached" };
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
  const { fundWallet } = useFundWallet();
  useEffect(() => {
    const revalidate = () => {
      if (sessionValid && document.visibilityState === "visible") void queryClient.fetchQuery(associationOptions).catch(() => undefined);
    };
    document.addEventListener("visibilitychange", revalidate);
    return () => document.removeEventListener("visibilitychange", revalidate);
  }, [queryClient, sessionValid]);
  const [deposit, setDeposit] = useState<{ address: string; walletLinkKey: string } | null>(null);
  const openingDeposit = useRef(false);
  const [fundingError, setFundingError] = useState(false);
  const [preference, setPreference] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const timer = window.setInterval(() => setNow(Date.now()), 1000); const update = () => setNow(Date.now()); window.addEventListener("focus", update); return () => { clearInterval(timer); window.removeEventListener("focus", update); }; }, []);
  const mainnet = process.env.NEXT_PUBLIC_DEBRO_CANARY === "true";
  const associatedAt = association.data?.associationVerifiedAt;
  const associationFreshAt = (time: number) => sessionValid && Number.isFinite(expiresAt) && expiresAt * 1000 > time &&
    (!mainnet || (association.data?.network === "mainnet" && association.data.sessionScope === sessionScope &&
      association.data.expiresAt * 1000 > time)) &&
    !association.isError && associatedAt !== undefined && time >= associatedAt && time - associatedAt < associationValidityMs;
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
  if (association.data && preference && !wallets.some(wallet => wallet.address === preference)) setPreference(null);
  const select = (value: string) => {
    if (value !== address && associationFreshAt(currentTime()) && wallets.some(wallet => wallet.address === value)) {
      setPreference(value);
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
  const canReceive = (time: number) => mainnet && associationFreshAt(time) &&
    association.data?.network === "mainnet" && association.data.manualMainnetDeposit && selected !== null;
  const canFund = canReceive(associationTime) || fundingRequest(now) !== null;
  const depositVisible = deposit !== null && deposit.address === address &&
    deposit.walletLinkKey === walletLinkKey && canReceive(associationTime);
  if (deposit && !depositVisible) setDeposit(null);
  const openFunding = async () => {
    if (mainnet) {
      if (!selected || !canReceive(currentTime()) || openingDeposit.current) return;
      openingDeposit.current = true;
      setFundingError(false);
      try {
        const verified = await queryClient.fetchQuery({ ...associationOptions, staleTime: 0 });
        if (verified.network === "mainnet" && verified.manualMainnetDeposit &&
            verified.sessionScope === sessionScope && verified.expiresAt * 1000 > currentTime() &&
            verified.associatedWallets.includes(selected.address)) {
          setDeposit({ address: selected.address, walletLinkKey });
        } else {
          setFundingError(true);
        }
      } catch {
        setFundingError(true);
      } finally {
        openingDeposit.current = false;
      }
      return;
    }
    const request = fundingRequest(currentTime());
    if (!request || !selected || !associationFreshAt(currentTime()) || !association.data?.associatedWallets.includes(selected.address)) return;
    setFundingError(false);
    try { await fundWallet(request); } catch { setFundingError(true); }
  };
  const wallet = { wallets, selected, select, canCopy, copySelected, canFund, openFunding, state } satisfies WalletContext;
  return <WalletSessionContext value={wallet}>
    {children}
    {depositVisible && <DepositDialog key={deposit.address} address={deposit.address} copy={copySelected}
      dismiss={() => setDeposit(null)} refreshing={query.isFetching}
      refresh={async () => {
        if (canReceive(currentTime())) await refreshPortfolio(queryClient, deposit.address);
      }}>
      <WalletBalance wallet={wallet} />
    </DepositDialog>}
    {fundingError && <p className="wallet-funding-error" role="alert">{getI18n().t("wallet.fundingError")}</p>}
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
