"use client";

import { useCallback, useEffect, useState } from "react";
import { getI18n } from "@/lib/i18n/index.mts";
import { base64ToBytes } from "@/lib/debro-direct/wire.mts";
import { shortenAddress } from "@/lib/debro-direct/view.mts";
import { useDirectSolanaWallet } from "@/lib/debro-direct/wallet/privy-adapter";
import type { SignOutcome } from "@/lib/debro-direct/wallet/contract.mts";
import type { DirectPreparedDTO, DirectSnapshotDTO } from "@/lib/debro-direct/types.mts";

export default function DirectWalletPanel() {
  if (!process.env.NEXT_PUBLIC_PRIVY_APP_ID) {
    return <section className="direct-card" aria-labelledby="direct-wallet-title">
      <h2 id="direct-wallet-title">{getI18n().t("direct.section.wallet")}</h2>
      <p className="direct-status">{getI18n().t("direct.unavailable")}</p>
    </section>;
  }
  return <LiveWalletPanel />;
}

function LiveWalletPanel() {
  const { t } = getI18n();
  const wallet = useDirectSolanaWallet();
  const address = wallet.selected?.address ?? null;
  const [snapshot, setSnapshot] = useState<DirectSnapshotDTO | null>(null);
  const [snapshotError, setSnapshotError] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [prepared, setPrepared] = useState<DirectPreparedDTO | null>(null);
  const [prepareError, setPrepareError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<SignOutcome | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!address) return;
    let cancelled = false;
    async function load() {
      try {
        const response = await fetch(
          `/api/debro-direct/snapshot?wallet=${encodeURIComponent(address!)}`,
          { cache: "no-store" },
        );
        if (!response.ok) throw new Error("snapshot unavailable");
        const data = await response.json() as DirectSnapshotDTO;
        if (!cancelled) {
          setSnapshot(data);
          setSnapshotError(false);
        }
      } catch {
        if (!cancelled) setSnapshotError(true);
      }
    }
    void load();
    return () => { cancelled = true; };
  }, [address, reloadKey]);

  const prepareAndSign = useCallback(async () => {
    if (!address || !wallet.selected) return;
    setBusy(true);
    setPrepared(null);
    setPrepareError(null);
    setOutcome(null);
    try {
      async function post(operation: "onboard" | "demo-bid") {
        const response = await fetch("/api/debro-direct/prepare", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ wallet: address, operation }),
        });
        return {
          ok: response.ok,
          data: await response.json() as DirectPreparedDTO & { error?: string; code?: string },
        };
      }
      let preparation = await post("onboard");
      // An already-onboarded maker cannot be onboarded twice; fall back to a
      // tiny unsigned demo bid. Both paths stay unsigned and never broadcast.
      if (!preparation.ok && preparation.data.code === "MAKER_STATE_ALREADY_EXISTS") {
        preparation = await post("demo-bid");
      }
      const data = preparation.data;
      if (!preparation.ok || !data.unsignedBase64) {
        setPrepareError(data.error ?? "prepare_failed");
        return;
      }
      setPrepared(data);
      const signResult = await wallet.sign(base64ToBytes(data.unsignedBase64), data.feePayer);
      setOutcome(signResult);
    } catch (error) {
      setPrepareError(error instanceof Error ? error.message : "prepare_failed");
    } finally {
      setBusy(false);
    }
  }, [address, wallet]);

  const visibleSnapshot = address ? snapshot : null;
  const outcomeLevel = outcome?.status === "signed" ? "success"
    : outcome?.status === "error" || outcome?.status === "unsupported-wallet" ? "error" : undefined;

  return <div className="direct-grid">
    <section className="direct-card" aria-labelledby="direct-wallet-title">
      <h2 id="direct-wallet-title">{t("direct.section.wallet")}</h2>
      {!wallet.ready
        ? <p className="direct-status">{t("auth.resolving")}</p>
        : wallet.wallets.length === 0
          ? <><p className="direct-status">{t("direct.wallet.none")}</p>
            <div className="direct-actions">
              <button type="button" className="direct-button" onClick={wallet.connect}>
                {t("direct.wallet.connect")}
              </button>
            </div></>
          : <>
            <ul className="direct-list">
              {wallet.wallets.map((candidate) => <li key={candidate.address}>
                <div>{shortenAddress(candidate.address, 6, 6)} · {candidate.source}</div>
                {wallet.selected?.address === candidate.address
                  ? <strong className="direct-note">{t("direct.wallet.selected")}</strong>
                  : <button type="button" className="direct-button direct-buttonSecondary"
                    onClick={() => wallet.select(candidate.address)}>
                    {t("direct.wallet.select")}
                  </button>}
              </li>)}
            </ul>
            <p className="direct-note">{t("direct.signing.finding")}</p>
          </>}
    </section>

    <section className="direct-card" aria-labelledby="direct-balances-title">
      <h2 id="direct-balances-title">{t("direct.section.balances")}</h2>
      {!address
        ? <p className="direct-status">{t("direct.wallet.none")}</p>
        : snapshotError
          ? <p className="direct-status" data-level="error" role="alert">{t("direct.error")}</p>
          : !visibleSnapshot
            ? <p className="direct-status">{t("direct.loading")}</p>
            : <>
              <p className="direct-meta">{shortenAddress(visibleSnapshot.walletAddress ?? address, 6, 6)}</p>
              <ul className="direct-list">
                {(visibleSnapshot.tokens ?? []).map((token) => <li key={token.symbol}>
                  <strong>{token.symbol}</strong>: {token.balanceDisplay ?? "—"}
                  <div className="direct-note">
                    {token.exists ? t("direct.balances.present") : t("direct.balances.missing")}
                    {" · "}{shortenAddress(token.associatedTokenAccount)}
                  </div>
                </li>)}
              </ul>
              <p className="direct-note">{t("direct.balances.note")}</p>
              <p className="direct-note">{t("direct.ata.future")}</p>
              {visibleSnapshot.onboarding
                ? <p className="direct-note">
                  {JSON.stringify(visibleSnapshot.onboarding)}
                </p>
                : null}
            </>}
      <div className="direct-actions">
        <button type="button" className="direct-button direct-buttonSecondary"
          onClick={() => setReloadKey((value) => value + 1)}>
          {t("direct.refresh")}
        </button>
      </div>
    </section>

    <section className="direct-card" aria-labelledby="direct-prepare-title">
      <h2 id="direct-prepare-title">{t("direct.section.prepare")}</h2>
      <h3>{t("direct.prepare.title")}</h3>
      <div className="direct-actions">
        <button type="button" className="direct-button" disabled={!address || !wallet.selected || busy}
          onClick={() => void prepareAndSign()}>
          {busy ? t("direct.prepare.busy") : t("direct.prepare.action")}
        </button>
      </div>
      {prepareError
        ? <p className="direct-status" data-level="error" role="alert">{t("direct.prepare.blocked")} · {prepareError}</p>
        : !prepared
          ? <p className="direct-status">{t("direct.prepare.idle")}</p>
          : <p className="direct-status" data-level="success">
            {t("direct.prepare.ready")}<br />
            {t("direct.field.market")}: {shortenAddress(prepared.details.makerStateAddress ?? "", 6, 6)}<br />
            {prepared.byteLength} · {shortenAddress(prepared.recentBlockhash, 6, 6)}
          </p>}
      {outcome
        ? <p className="direct-status" data-level={outcomeLevel} role={outcome.status === "signed" ? "status" : "alert"}>
          {outcome.status === "rejected" ? t("direct.wallet.rejected")
            : outcome.status === "unsupported-wallet" ? t("direct.wallet.unsupported")
              : outcome.message}
          {outcome.inspection ? <><br />{shortenAddress(outcome.inspection.signature ?? "", 10, 10)}</> : null}
        </p>
        : null}
      <p className="direct-note">{t("direct.notice")}</p>
    </section>
  </div>;
}
