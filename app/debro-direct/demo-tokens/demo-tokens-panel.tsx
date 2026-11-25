"use client";

import { useEffect, useState } from "react";
import { getI18n } from "@/lib/i18n/index.mts";
import { shortenAddress } from "@/lib/debro-direct/view.mts";
import { useDirectSolanaWallet } from "@/lib/debro-direct/wallet/privy-adapter";
import { isStaleRequest, visibleValue, type WalletScoped } from "@/lib/debro-direct/wallet/state.mts";
import { faucetViewState, type FaucetStatusDTO } from "@/lib/debro-direct/faucet/status.mts";
import type { DirectSnapshotDTO } from "@/lib/debro-direct/types.mts";

const stateKey = {
  loading: "direct.faucet.state.loading",
  unavailable: "direct.faucet.state.unavailable",
  "no-wallet": "direct.faucet.state.noWallet",
  eligible: "direct.faucet.state.eligible",
  processing: "direct.faucet.state.processing",
  success: "direct.faucet.state.success",
  cooldown: "direct.faucet.state.cooldown",
  error: "direct.faucet.state.error",
} as const;

export default function DemoTokensPanel({ status }: { status: FaucetStatusDTO }) {
  const { t } = getI18n();
  const wallet = useDirectSolanaWallet();
  const address = wallet.selected?.address ?? null;
  const [entry, setEntry] = useState<WalletScoped<DirectSnapshotDTO | null> | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (!address) return;
    const requested = address;
    let cancelled = false;
    async function load() {
      try {
        const response = await fetch(
          `/api/debro-direct/snapshot?wallet=${encodeURIComponent(requested)}`,
          { cache: "no-store" },
        );
        if (!response.ok) throw new Error("snapshot unavailable");
        const data = await response.json() as DirectSnapshotDTO;
        if (cancelled || isStaleRequest(requested, address)) return;
        setEntry({ wallet: requested, value: data });
      } catch {
        if (cancelled || isStaleRequest(requested, address)) return;
        setEntry({ wallet: requested, value: null });
      }
    }
    void load();
    return () => { cancelled = true; };
  }, [address, reloadKey]);

  const snapshot = visibleValue(entry, address);
  const balancesLoaded = !address || snapshot !== null;
  const view = faucetViewState({
    loaded: balancesLoaded,
    available: status.available,
    wallet: address,
    busy: false,
    outcome: null,
  });

  return <div className="direct-grid">
    <section className="direct-card" aria-labelledby="faucet-wallet-title">
      <h2 id="faucet-wallet-title">{t("direct.faucet.wallet")}</h2>
      {!wallet.ready
        ? <p className="direct-status">{t("auth.resolving")}</p>
        : !address
          ? <p className="direct-status">{t("direct.wallet.none")}</p>
          : <>
            <p className="direct-meta">{shortenAddress(address, 6, 6)}</p>
            <p className="direct-note">{t("direct.faucet.walletNote")}</p>
          </>}
    </section>

    <section className="direct-card" aria-labelledby="faucet-balances-title">
      <h2 id="faucet-balances-title">{t("direct.faucet.balances")}</h2>
      {!address
        ? <p className="direct-status">{t("direct.wallet.none")}</p>
        : !snapshot
          ? <p className="direct-status">{t("direct.loading")}</p>
          : <ul className="direct-list">
            {(snapshot.tokens ?? []).map((token) => <li key={token.symbol}>
              <strong>{token.symbol}</strong>: {token.balanceDisplay ?? "—"}
              <div className="direct-note">
                {token.exists ? t("direct.balances.present") : t("direct.balances.missing")}
              </div>
            </li>)}
          </ul>}
      <div className="direct-actions">
        <button type="button" className="direct-button direct-buttonSecondary"
          onClick={() => setReloadKey((value) => value + 1)}>
          {t("direct.refresh")}
        </button>
      </div>
    </section>

    <section className="direct-card" aria-labelledby="faucet-claim-title">
      <h2 id="faucet-claim-title">{t("direct.faucet.claim")}</h2>
      <ul className="direct-list">
        {status.amounts.map((amount) => <li key={amount.symbol}>
          <strong>{amount.symbol}</strong>: {amount.amount}
        </li>)}
      </ul>
      <p className="direct-status" data-level={view === "unavailable" || view === "error" ? "error" : undefined}
        role={view === "unavailable" || view === "error" ? "alert" : "status"}>
        {t(stateKey[view])}
      </p>
      <div className="direct-actions">
        <button type="button" className="direct-button" disabled>
          {t("direct.faucet.action")}
        </button>
      </div>
    </section>
  </div>;
}
