"use client";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { portfolioOptions } from "@/lib/data/portfolio.mts";
import { selectedAddress, fundsFresh, formatAtoms, copyAddress } from "@/lib/portfolio/funds-view.mts";
import { getI18n } from "@/lib/i18n/index.mts";
import Button from "@/components/ui/Button";

type Wallet = { address: string; solLamports?: string; usdcTotalAtoms?: string; usdcAvailableAtoms?: string };
type WalletContext = { wallets: Wallet[]; selected: Wallet | null; select: (address: string) => void; canCopy: boolean; copySelected: () => Promise<"copied" | "error">; state: "loading" | "unavailable" | "stale" | "noWallet" | "select" | "fresh" };
export const WalletSessionContext = createContext<WalletContext | null>(null);
export const useWalletSession = () => useContext(WalletSessionContext);
export function WalletSession({ children }: { children: ReactNode }) {
  const query = useQuery(portfolioOptions);
  const [preference, setPreference] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const timer = window.setInterval(() => setNow(Date.now()), 1000); const update = () => setNow(Date.now()); window.addEventListener("focus", update); return () => { clearInterval(timer); window.removeEventListener("focus", update); }; }, []);
  const wallets = (query.data?.associatedWallets ?? []).map(address => ({ address, ...query.data?.walletBalances?.find(item => item.address === address) }));
  const address = selectedAddress(wallets, preference);
  const selected = wallets.find(wallet => wallet.address === address) ?? null;
  const associationFresh = Boolean(query.data && fundsFresh(query.data.fetchedAt, now, query.isError));
  const canCopy = associationFresh && selected !== null;
  const state = !query.data ? query.isError ? "unavailable" : "loading" : !associationFresh ? "stale" : query.data.walletCount === 0 ? "noWallet" : query.data.fundsStatus === "unavailable" ? "unavailable" : !selected ? "select" : selected.solLamports === undefined || selected.usdcAvailableAtoms === undefined ? "unavailable" : "fresh";
  if (query.data && preference && !wallets.some(wallet => wallet.address === preference)) setPreference(null);
  const select = (value: string) => { if (associationFresh && wallets.some(wallet => wallet.address === value)) setPreference(value); };
  const copySelected = async () => {
    if (!selected || !query.data || !fundsFresh(query.data.fetchedAt, Date.now(), query.isError) || !query.data.associatedWallets?.includes(selected.address)) return "error" as const;
    return copyAddress(navigator.clipboard, selected.address);
  };
  return <WalletSessionContext value={{ wallets, selected, select, canCopy, copySelected, state }}>{children}</WalletSessionContext>;
}
export function WalletFunds() {
  const wallet = useWalletSession(); const { t } = getI18n();
  if (!wallet) return null;
  const messages = { loading: "wallet.loading", unavailable: "wallet.unavailable", stale: "wallet.stale", noWallet: "wallet.noWallet", select: "wallet.selectPrompt" } as const;
  return <div className="wallet-funds"><p className="wallet-funds__label">{t("wallet.selectedFunds")}</p>
    {wallet.state === "fresh" && wallet.selected?.usdcAvailableAtoms !== undefined && wallet.selected.solLamports !== undefined ? <><p>{t("wallet.usdcAvailable")}: <strong>{formatAtoms(wallet.selected.usdcAvailableAtoms, 6)} USDC</strong></p><p>{t("wallet.sol")}: <strong>{formatAtoms(wallet.selected.solLamports, 9)} SOL</strong></p><p className="wallet-funds__note">{t("wallet.readOnly")}</p></> : <p role="status">{t(messages[wallet.state === "fresh" ? "unavailable" : wallet.state])}</p>}
    <Button variant="secondary" size="sm" disabled title={t("wallet.depositUnavailable")}>{t("wallet.deposit.title")}</Button>
  </div>;
}
