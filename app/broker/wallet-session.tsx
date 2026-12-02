"use client";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { portfolioOptions } from "@/lib/data/portfolio.mts";
import { selectedAddress, fundsFresh, formatAtoms, depositAddress, copyAddress } from "@/lib/portfolio/funds-view.mts";
import { getI18n } from "@/lib/i18n/index.mts";
import Button from "@/components/ui/Button";

type Wallet = { address: string; solLamports: string; usdcTotalAtoms: string; usdcAvailableAtoms: string };
type WalletContext = { wallets: Wallet[]; selected: Wallet | null; select: (address: string) => void; state: "loading" | "unavailable" | "stale" | "noWallet" | "select" | "fresh"; openDeposit: () => void };
export const WalletSessionContext = createContext<WalletContext | null>(null);
export const useWalletSession = () => useContext(WalletSessionContext);
export function WalletSession({ children }: { children: ReactNode }) {
  const query = useQuery(portfolioOptions);
  const [preference, setPreference] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [copied, setCopied] = useState<"idle" | "copied" | "error">("idle");
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const { t } = getI18n();
  useEffect(() => { const timer = window.setInterval(() => setNow(Date.now()), 1000); const update = () => setNow(Date.now()); window.addEventListener("focus", update); return () => { clearInterval(timer); window.removeEventListener("focus", update); }; }, []);
  const wallets = query.data?.walletBalances ?? [];
  const address = selectedAddress(wallets, preference);
  const selected = wallets.find(wallet => wallet.address === address) ?? null;
  const fresh = Boolean(query.data && fundsFresh(query.data.fetchedAt, now, query.isError));
  const state = !query.data ? query.isError ? "unavailable" : "loading" : !fresh ? "stale" : query.data.walletCount === 0 ? "noWallet" : !query.data.walletBalances ? "unavailable" : !selected ? "select" : "fresh";
  if (query.data && preference && !wallets.some(wallet => wallet.address === preference)) setPreference(null);
  const openDeposit = () => { if (!depositAddress(state, selected, Boolean(query.data && fundsFresh(query.data.fetchedAt, Date.now(), query.isError)))) return; setCopied("idle"); opener.current = document.activeElement as HTMLElement; dialog.current?.showModal(); };
  const select = (value: string) => { if (fresh && wallets.some(wallet => wallet.address === value)) setPreference(value); };
  return <WalletSessionContext value={{ wallets, selected, select, state, openDeposit }}>
    {children}
    <dialog ref={dialog} className="broker-searchDialog wallet-dialog" aria-labelledby="wallet-deposit-title" onClose={() => { if (opener.current?.isConnected) opener.current.focus(); else document.querySelector<HTMLButtonElement>(".broker-avatar")?.focus(); }}>
      <div className="wallet-dialog__content"><h2 id="wallet-deposit-title">{t("wallet.deposit.title")}</h2>
        <p>{t("wallet.deposit.network")}</p><p>{t("wallet.deposit.assets")}</p><p>{t("wallet.deposit.warning")}</p>
        {state === "fresh" && selected ? <><p className="wallet-address">{selected.address}</p><Button variant="secondary" onClick={() => { const destination = depositAddress(state, selected, Boolean(query.data && fundsFresh(query.data.fetchedAt, Date.now(), query.isError))); if (!destination) return; void copyAddress(navigator.clipboard, destination).then(setCopied); }}>{t("wallet.deposit.copy")}</Button><span role="status">{copied === "copied" ? t("wallet.deposit.copied") : copied === "error" ? t("wallet.deposit.copyFailed") : ""}</span></> : <p role="status">{t("wallet.unavailable")}</p>}
        <Button variant="ghost" onClick={() => dialog.current?.close()}>{t("wallet.deposit.close")}</Button>
      </div>
    </dialog>
  </WalletSessionContext>;
}
export function WalletFunds() {
  const wallet = useWalletSession(); const { t } = getI18n();
  if (!wallet) return null;
  const messages = { loading: "wallet.loading", unavailable: "wallet.unavailable", stale: "wallet.stale", noWallet: "wallet.noWallet", select: "wallet.selectPrompt" } as const;
  return <div className="wallet-funds"><p className="wallet-funds__label">{t("wallet.selectedFunds")}</p>
    {wallet.state === "fresh" && wallet.selected ? <><p>{t("wallet.usdcAvailable")}: <strong>{formatAtoms(wallet.selected.usdcAvailableAtoms, 6)} USDC</strong></p><p>{t("wallet.sol")}: <strong>{formatAtoms(wallet.selected.solLamports, 9)} SOL</strong></p><p className="wallet-funds__note">{t("wallet.readOnly")}</p></> : <p role="status">{t(messages[wallet.state === "fresh" ? "unavailable" : wallet.state])}</p>}
    <Button variant="secondary" size="sm" disabled={wallet.state !== "fresh"} onClick={wallet.openDeposit}>{t("wallet.deposit.title")}</Button>
  </div>;
}
export function WalletSelector() {
  const wallet = useWalletSession(); const { t } = getI18n();
  if (!wallet) return null;
  const selected = wallet.selected?.address;
  const status = wallet.state === "loading" ? "wallet.loading" : wallet.state === "unavailable" ? "wallet.unavailable" : wallet.state === "stale" ? "wallet.stale" : "wallet.noWallet";
  return <div className="wallet-selector">
    {wallet.wallets.length > 1 && selected ? <p>{t("wallet.address")}: {selected.slice(0, 6)}…{selected.slice(-6)}</p> : null}
    {wallet.wallets.length > 1 ? <label>{t("wallet.selectLabel")}<select value={selected ?? ""} disabled={wallet.state === "stale" || wallet.state === "unavailable"} onChange={event => wallet.select(event.target.value)}><option value="">{t("wallet.selectPrompt")}</option>{wallet.wallets.map(item => <option value={item.address} key={item.address}>{item.address}</option>)}</select></label> : selected ? <p>{t("wallet.address")}: {selected.slice(0, 6)}…{selected.slice(-6)}</p> : <p>{t(status)}</p>}
    <Button variant="ghost" size="sm" disabled={wallet.state !== "fresh"} onClick={wallet.openDeposit}>{t("wallet.deposit.title")}</Button>
  </div>;
}
