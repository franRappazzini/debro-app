"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import Button from "@/components/ui/Button";
import { getI18n } from "@/lib/i18n/index.mts";
import { walletNetworks } from "@/lib/portfolio/networks.mts";

export default function DepositDialog({ address, copy, dismiss, refreshing, refresh, children }: {
  address: string;
  copy: () => Promise<"copied" | "error">;
  dismiss: () => void;
  refreshing: boolean;
  refresh: () => Promise<void>;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const description = useId();
  const [copyStatus, setCopyStatus] = useState<"copied" | "error">();
  const { t } = getI18n();

  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);

  return <dialog ref={dialog} className="broker-modal deposit-dialog" aria-labelledby={title} aria-describedby={description}
    onCancel={event => { event.preventDefault(); dismiss(); }}>
    <div className="deposit-dialog__body">
      <h2 id={title}>{t("wallet.deposit.title")}</h2>
      <p id={description}>{t("wallet.deposit.instructions")}</p>
      <div>
        <p>{t("wallet.deposit.address")}</p>
        <code>{address}</code>
      </div>
      <div>
        <Button type="button" variant="secondary" onClick={() => void copy().then(setCopyStatus)}>{t("wallet.copyAddress")}</Button>
        <p role="status">{copyStatus === "copied" ? t("wallet.copySuccess") : copyStatus === "error" ? t("wallet.copyError") : null}</p>
      </div>
      <div>
        <p>{t("wallet.deposit.usdcMint")}</p>
        <code>{walletNetworks.mainnet.usdcMint}</code>
      </div>
      <div className="wallet-funds" aria-live="polite">{children}</div>
      <Button type="button" disabled={refreshing} onClick={() => void refresh().catch(() => undefined)}>
        {t(refreshing ? "wallet.deposit.refreshing" : "wallet.deposit.refresh")}
      </Button>
      <Button type="button" variant="secondary" onClick={dismiss}>{t("designSystem.close")}</Button>
    </div>
  </dialog>;
}
