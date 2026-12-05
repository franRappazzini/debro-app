"use client";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { usePathname } from "next/navigation";
import { useFundWallet } from "@privy-io/react-auth/solana";
import { fundingPreviewRequest } from "@/lib/portfolio/funding-preview.mts";
import { associationOptions, associationValidityMs, portfolioOptions, portfolioRefreshDue, portfolioRefreshMs, portfolioRoute, refreshPortfolio } from "@/lib/data/portfolio.mts";
import { selectedAddress, fundsFresh, indexedFundsFresh, formatAtoms, copyAddress } from "@/lib/portfolio/funds-view.mts";
import { getI18n } from "@/lib/i18n/index.mts";
import Button from "@/components/ui/Button";

const currentTime = () => Date.now();

type Wallet = { address: string; solLamports?: string; usdcTotalAtoms?: string; usdcAvailableAtoms?: string };
type WalletContext = { wallets: Wallet[]; selected: Wallet | null; select: (address: string) => void; canCopy: boolean; copySelected: () => Promise<"copied" | "error">; canFund: boolean; openFunding: () => Promise<void>; state: "loading" | "disabled" | "unavailable" | "stale" | "noWallet" | "select" | "fresh" };
export const WalletSessionContext = createContext<WalletContext | null>(null);
export const useWalletSession = () => useContext(WalletSessionContext);
export function WalletSession({ children, sessionValid, expiresAt, walletLinkKey }: { children: ReactNode; sessionValid: boolean; expiresAt: number; walletLinkKey: string }) {
  const pathname = usePathname();
  const onPortfolioRoute = portfolioRoute(pathname);
  const query = useQuery({ ...portfolioOptions, enabled: sessionValid,
    refetchInterval: onPortfolioRoute ? portfolioRefreshMs : false, refetchIntervalInBackground: false });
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
      void queryClient.resetQueries({ queryKey: portfolioOptions.queryKey, exact: true });
    }
  }, [queryClient, sessionValid, verifiedWalletSet]);
  const { fundWallet } = useFundWallet();
  useEffect(() => {
    if (sessionValid && onPortfolioRoute && document.visibilityState === "visible" &&
        portfolioRefreshDue(queryClient.getQueryState(portfolioOptions.queryKey)?.dataUpdatedAt ?? 0, Date.now())) {
      void refreshPortfolio(queryClient).catch(() => undefined);
    }
  }, [pathname, onPortfolioRoute, queryClient, sessionValid]);
  useEffect(() => {
    const revalidate = () => {
      if (sessionValid && document.visibilityState === "visible") void queryClient.fetchQuery(associationOptions).catch(() => undefined);
    };
    document.addEventListener("visibilitychange", revalidate);
    return () => document.removeEventListener("visibilitychange", revalidate);
  }, [queryClient, sessionValid]);
  const [fundingError, setFundingError] = useState(false);
  const [preference, setPreference] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const timer = window.setInterval(() => setNow(Date.now()), 1000); const update = () => setNow(Date.now()); window.addEventListener("focus", update); return () => { clearInterval(timer); window.removeEventListener("focus", update); }; }, []);
  const wallets = (addresses ?? []).map(address => ({ address, ...query.data?.walletBalances?.find(item => item.address === address) }));
  const associatedAt = association.data?.associationVerifiedAt;
  const associationFreshAt = (time: number) => sessionValid && Number.isFinite(expiresAt) && expiresAt * 1000 > time &&
    !association.isError && associatedAt !== undefined && time >= associatedAt && time - associatedAt < associationValidityMs;
  const associationFresh = associationFreshAt(now);
  const address = associationFresh ? selectedAddress(wallets, preference) : null;
  const selected = wallets.find(wallet => wallet.address === address) ?? null;
  const balanceFresh = Boolean(query.data && query.data.fundsStatus !== "stale" && query.data.fundsStatus !== "unavailable" &&
    (query.data.cluster === "mainnet" ? indexedFundsFresh(query.data.fetchedAt, query.data.indexedAt, now, query.isError)
      : fundsFresh(query.data.fetchedAt, now, query.isError)));
  const canCopy = associationFresh && selected !== null;
  const state = query.data?.fundsStatus === "disabled" ? (fundsFresh(query.data.fetchedAt, now, query.isError) ? "disabled" : "unavailable") : !query.data ? query.isError ? "unavailable" : "loading" : query.data.fundsStatus === "unavailable" ? "unavailable" : !associationFresh || !balanceFresh ? "stale" : query.data.walletCount === 0 ? "noWallet" : !selected ? "select" : selected.solLamports === undefined || selected.usdcAvailableAtoms === undefined ? "unavailable" : "fresh";
  if (association.data && preference && !wallets.some(wallet => wallet.address === preference)) setPreference(null);
  const select = (value: string) => {
    if (value !== address && associationFreshAt(currentTime()) && wallets.some(wallet => wallet.address === value)) {
      setPreference(value);
      void refreshPortfolio(queryClient).catch(() => undefined);
    }
  };
  const copySelected = async () => {
    if (!selected || !associationFreshAt(currentTime())) return "error" as const;
    return copyAddress(navigator.clipboard, selected.address);
  };
  const fundingRequest = (time: number) => !associationFresh || !balanceFresh || process.env.NEXT_PUBLIC_DEBRO_CANARY === "true" ? null : fundingPreviewRequest({
    mode: process.env.NODE_ENV, flag: process.env.NEXT_PUBLIC_PRIVY_FUNDING_PREVIEW,
    hostname: typeof window === "undefined" ? "" : window.location.hostname,
    sessionValid, expiresAt, selected: selected?.address ?? null,
    associatedWallets: association.data?.associatedWallets, fetchedAt: query.data?.fetchedAt, failed: query.isError, now: time,
  });
  const canFund = fundingRequest(now) !== null;
  const openFunding = async () => {
    const request = fundingRequest(currentTime());
    if (!request || !selected || !associationFreshAt(currentTime()) || !association.data?.associatedWallets.includes(selected.address)) return;
    setFundingError(false);
    try { await fundWallet(request); } catch { setFundingError(true); }
  };
  return <WalletSessionContext value={{ wallets, selected, select, canCopy, copySelected, canFund, openFunding, state }}>{children}{fundingError ? <p className="wallet-funding-error" role="alert">{getI18n().t("wallet.fundingError")}</p> : null}</WalletSessionContext>;
}
export function WalletFunds() {
  const wallet = useWalletSession(); const { t } = getI18n();
  if (!wallet) return null;
  const messages = { loading: "wallet.loading", disabled: "broker.portfolio.readsDisabled", unavailable: "wallet.unavailable", stale: "wallet.stale", noWallet: "wallet.noWallet", select: "wallet.selectPrompt" } as const;
  return <div className="wallet-funds"><p className="wallet-funds__label">{t(process.env.NEXT_PUBLIC_DEBRO_CANARY === "true" ? "wallet.selectedFundsMainnet" : "wallet.selectedFunds")}</p>
    {(wallet.state === "fresh" || wallet.state === "stale") && wallet.selected?.usdcAvailableAtoms !== undefined && wallet.selected.solLamports !== undefined ? <><p>{t(process.env.NEXT_PUBLIC_DEBRO_CANARY === "true" ? "wallet.usdcBalance" : "wallet.usdcAvailable")}: <strong>{formatAtoms(wallet.selected.usdcAvailableAtoms, 6)} USDC</strong></p><p>{t("wallet.sol")}: <strong>{formatAtoms(wallet.selected.solLamports, 9)} SOL</strong></p><p className="wallet-funds__note" role={wallet.state === "stale" ? "status" : undefined}>{t(wallet.state === "stale" ? "wallet.stale" : process.env.NEXT_PUBLIC_DEBRO_CANARY === "true" ? "wallet.indexedBalance" : "wallet.readOnly")}</p></> : <p role="status">{t(messages[wallet.state === "fresh" ? "unavailable" : wallet.state])}</p>}
    <Button variant="secondary" size="sm" disabled={!wallet.canFund} title={!wallet.canFund ? t("wallet.depositUnavailable") : undefined} onClick={() => void wallet.openFunding()}>{t("wallet.deposit.title")}</Button>
  </div>;
}
