"use client";

import { useEffect, useRef, useState } from "react";
import { getI18n } from "@/lib/i18n/index.mts";
import { useBrokerAccount } from "../auth/broker-session";
import Icon from "./icons";
import { WalletSelector } from "./wallet-session";

export default function Account() {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const account = useBrokerAccount();
  const { t } = getI18n();
  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") { setOpen(false); trigger.current?.focus(); } };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("pointerdown", close); document.removeEventListener("keydown", escape); };
  }, [open]);
  return <div ref={root} className="broker-account">
    <button ref={trigger} className="broker-iconButton broker-avatar" aria-label={t("broker.account")} aria-expanded={open} aria-controls="account-options" onClick={() => setOpen(value => !value)}><Icon name="account" /></button>
    {open && <div className="broker-accountMenu" id="account-options"><p>{t("auth.signedIn")}</p><WalletSelector /><button disabled={account.busy} onClick={() => void account.logout()}>{t("auth.logout")}</button></div>}
  </div>;
}
