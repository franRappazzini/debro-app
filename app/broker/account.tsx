"use client";

import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { getI18n } from "@/lib/i18n/index.mts";
import { useBrokerAccount } from "../auth/broker-session";
import Icon from "./icons";
import SystemIcon from "@/components/ui/Icon";
import { useWalletSession } from "./wallet-session";
import { useDevelopmentMainnetReads } from "@/app/auth/chain";
import { usePrivy } from "@privy-io/react-auth";

export default function Account() {
  const [open, setOpen] = useState(false);
  const [copyState, setCopyState] = useState<"idle" | "copied" | "error">("idle");
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const account = useBrokerAccount();
  const wallet = useWalletSession();
  const mainnetReads = useDevelopmentMainnetReads();
  const { linkWallet } = usePrivy();
  const { t } = getI18n();
  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) { setOpen(false); window.setTimeout(() => trigger.current?.focus(), 0); } };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") { setOpen(false); trigger.current?.focus(); } };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("pointerdown", close); document.removeEventListener("keydown", escape); };
  }, [open]);
  useEffect(() => {
    if (copyState === "idle") return;
    const timer = window.setTimeout(() => setCopyState("idle"), 1800);
    return () => window.clearTimeout(timer);
  }, [copyState]);
  const selected = wallet?.selected?.address;
  return <div ref={root} className="broker-account">
    <button ref={trigger} className="broker-iconButton broker-avatar" aria-label={t("broker.account")} aria-expanded={open} aria-controls="account-options" onClick={() => { setOpen(value => !value); setCopyState("idle"); }}><Icon name="account" /></button>
    {open && <div className="broker-accountMenu" id="account-options">
      <div className="account-wallet-row">
        <span className="account-wallet-address">{selected ? `${selected.slice(0, 6)}…${selected.slice(-6)}` : wallet?.wallets.length ? t("wallet.selectLabel") : wallet?.state === "loading" ? t("wallet.loading") : wallet?.state === "unavailable" || wallet?.state === "stale" ? t("wallet.unavailable") : t("wallet.noWallet")}</span>
        {wallet && (wallet.wallets.length > 1 || mainnetReads && wallet.wallets.length === 1) ? <select className="account-wallet-select" aria-label={t("wallet.selectLabel")} value={selected ?? ""} disabled={wallet.associationState !== "verified"} onChange={event => { wallet.select(event.target.value); setCopyState("idle"); }}><option value="">{t("wallet.selectLabel")}</option>{wallet.wallets.map(item => <option key={item.address} value={item.address}>{item.address}</option>)}</select> : null}
        <button type="button" className="account-copy" disabled={!wallet?.canCopy} aria-label={t("wallet.copyAddress")} onClick={() => { if (wallet?.canCopy) void wallet.copySelected().then(setCopyState); }}><SystemIcon name={copyState === "copied" ? "check" : "copy"} size={18} /></button>
        <span className="ds-visually-hidden" role="status">{copyState === "copied" ? t("wallet.copySuccess") : copyState === "error" ? t("wallet.copyError") : ""}</span>
      </div>
      <div className="account-menu-section">
        {mainnetReads && <button type="button" className="account-menu-action" onClick={() => linkWallet()}>{t("wallet.link")}</button>}
        <button type="button" className="account-menu-action" disabled={!wallet?.canFund} title={!wallet?.canFund ? t("wallet.depositUnavailable") : undefined} onClick={() => { flushSync(() => setOpen(false)); trigger.current?.focus(); void wallet?.openFunding(); }}><SystemIcon name="inbox" size={18} /><span>{t("wallet.deposit.title")}</span></button>
        <button type="button" className="account-menu-action" disabled={!wallet?.canWithdraw} title={!wallet?.canWithdraw ? t("wallet.withdrawUnavailable") : undefined} onClick={() => { flushSync(() => setOpen(false)); trigger.current?.focus(); void wallet?.openWithdraw(); }}><SystemIcon name="arrow-up" size={18} /><span>{t("wallet.withdraw.title")}</span></button>
      </div>
      <div className="account-menu-section"><button type="button" className="account-menu-action" disabled={account.busy} onClick={() => void account.logout()}><SystemIcon name="logout" size={18} /><span>{t("auth.logout")}</span></button></div>
    </div>}
  </div>;
}
