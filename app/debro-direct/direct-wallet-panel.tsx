"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { getI18n } from "@/lib/i18n/index.mts";
import { base64ToBytes } from "@/lib/debro-direct/wire.mts";
import { readDevnetRpcConfig } from "@/lib/debro-direct/rpc-config.mts";
import { shortenAddress, walletSetupState, type WalletSetupState } from "@/lib/debro-direct/view.mts";
import { useDirectSolanaWallet, type DirectWalletState } from "@/lib/debro-direct/wallet/privy-adapter";
import type { SignOutcome } from "@/lib/debro-direct/wallet/contract.mts";
import { isStaleRequest, visibleValue, type WalletScoped } from "@/lib/debro-direct/wallet/state.mts";
import type { DirectPreparedDTO, DirectSnapshotDTO } from "@/lib/debro-direct/types.mts";

interface SnapshotState {
  readonly data: DirectSnapshotDTO | null;
  readonly error: boolean;
}

function setupMessageKey(state: WalletSetupState) {
  return state === "ready" ? "direct.setup.ready"
    : state === "partial" ? "direct.setup.partial"
      : state === "new-wallet" ? "direct.setup.new"
        : null;
}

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

  // Wallet-dependent sections are keyed by address. Selecting a different
  // wallet unmounts them, so no snapshot, prepared bytes, outcome or error from
  // another wallet can be shown, even after switching back.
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
          </>}
    </section>

    <BalancesPanel key={`balances:${address ?? "none"}`} address={address} />
    <PreparePanel key={`prepare:${address ?? "none"}`} address={address} sign={wallet.sign} />
  </div>;
}

function BalancesPanel({ address }: { address: string | null }) {
  const { t } = getI18n();
  const [entry, setEntry] = useState<WalletScoped<SnapshotState> | null>(null);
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
        setEntry({ wallet: requested, value: { data, error: false } });
      } catch {
        if (cancelled || isStaleRequest(requested, address)) return;
        setEntry({ wallet: requested, value: { data: null, error: true } });
      }
    }
    void load();
    return () => { cancelled = true; };
  }, [address, reloadKey]);

  const state = visibleValue(entry, address);
  return <section className="direct-card" aria-labelledby="direct-balances-title">
    <h2 id="direct-balances-title">{t("direct.section.balances")}</h2>
    {!address
      ? <p className="direct-status">{t("direct.wallet.none")}</p>
      : state?.error
        ? <p className="direct-status" data-level="error" role="alert">{t("direct.error")}</p>
        : !state?.data
          ? <p className="direct-status">{t("direct.loading")}</p>
          : <>
            <p className="direct-meta">{shortenAddress(state.data.walletAddress ?? address, 6, 6)}</p>
            <ul className="direct-list">
              {(state.data.tokens ?? []).map((token) => <li key={token.symbol}>
                <strong>{token.symbol}</strong>: {token.balanceDisplay ?? "—"}
                <div className="direct-note">
                  {token.exists ? t("direct.balances.present") : t("direct.balances.missing")}
                  {" · "}{shortenAddress(token.associatedTokenAccount)}
                </div>
              </li>)}
            </ul>
            <p className="direct-note">{t("direct.balances.note")}</p>
            {(() => {
              const key = setupMessageKey(
                walletSetupState(state.data.onboarding, state.data.tokens),
              );
              return key ? <p className="direct-note">{t(key)}</p> : null;
            })()}
          </>}
    <div className="direct-actions">
      <button type="button" className="direct-button direct-buttonSecondary"
        onClick={() => setReloadKey((value) => value + 1)}>
        {t("direct.refresh")}
      </button>
    </div>
  </section>;
}

export function PreparePanel({ address, sign }: { address: string | null; sign: DirectWalletState["sign"] }) {
  const { t } = getI18n();
  const [preparedEntry, setPreparedEntry] = useState<WalletScoped<DirectPreparedDTO> | null>(null);
  const [errorEntry, setErrorEntry] = useState<WalletScoped<string> | null>(null);
  const [outcomeEntry, setOutcomeEntry] = useState<WalletScoped<SignOutcome> | null>(null);
  const [busyEntry, setBusyEntry] = useState<WalletScoped<boolean> | null>(null);
  const mountedRef = useRef(false);
  const rpcReady = readDevnetRpcConfig().ok;
  // React Strict Mode may run setup -> cleanup -> setup in development. Reset on
  // every setup so the ref is true whenever this panel is actually mounted.
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const prepareAndSign = useCallback(async () => {
    if (!address || !rpcReady) return;
    const requested = address;
    const active = () => mountedRef.current && !isStaleRequest(requested, address);
    setBusyEntry({ wallet: requested, value: true });
    setErrorEntry(null);
    setPreparedEntry(null);
    setOutcomeEntry(null);
    try {
      async function post(operation: "onboard" | "demo-bid") {
        const response = await fetch("/api/debro-direct/prepare", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ wallet: requested, operation }),
        });
        return {
          ok: response.ok,
          data: await response.json() as DirectPreparedDTO & { error?: string; code?: string },
        };
      }
      let preparation = await post("onboard");
      if (!active()) return;
      // An already-onboarded maker cannot be onboarded twice; fall back to a
      // tiny unsigned demo bid. Both paths stay unsigned and never broadcast.
      if (!preparation.ok && preparation.data.code === "MAKER_STATE_ALREADY_EXISTS") {
        preparation = await post("demo-bid");
        if (!active()) return;
      }
      const data = preparation.data;
      if (!preparation.ok || !data.unsignedBase64) {
        setErrorEntry({ wallet: requested, value: data.error ?? "prepare_failed" });
        return;
      }
      setPreparedEntry({ wallet: requested, value: data });
      const signResult = await sign(base64ToBytes(data.unsignedBase64), data.feePayer);
      if (!active()) return;
      setOutcomeEntry({ wallet: requested, value: signResult });
    } catch (error) {
      if (!active()) return;
      setErrorEntry({
        wallet: requested,
        value: error instanceof Error ? error.message : "prepare_failed",
      });
    } finally {
      if (active()) setBusyEntry({ wallet: requested, value: false });
    }
  }, [address, sign, rpcReady]);

  const prepareError = visibleValue(errorEntry, address);
  const prepared = visibleValue(preparedEntry, address);
  const outcome = visibleValue(outcomeEntry, address);
  const busy = visibleValue(busyEntry, address) ?? false;
  const outcomeLevel = outcome?.status === "error" || outcome?.status === "unsupported-wallet"
    ? "error" : undefined;

  return <section className="direct-card" aria-labelledby="direct-prepare-title">
    <h2 id="direct-prepare-title">{t("direct.section.prepare")}</h2>
    <h3>{t("direct.prepare.title")}</h3>
    <div className="direct-actions">
      <button type="button" className="direct-button" disabled={!address || busy || !rpcReady}
        onClick={() => void prepareAndSign()}>
        {busy ? t("direct.prepare.busy") : t("direct.prepare.action")}
      </button>
    </div>
    {!rpcReady
      ? <p className="direct-status" data-level="error" role="alert">{t("direct.rpc.unavailable")}</p>
      : prepareError
        ? <p className="direct-status" data-level="error" role="alert">{t("direct.prepare.blocked")} · {prepareError}</p>
        : !prepared
          ? <p className="direct-status">{t("direct.prepare.idle")}</p>
          : <p className="direct-status" data-level="success">
            {outcome?.status === "structurally-valid-unverified"
              ? t("direct.prepare.signed") : t("direct.prepare.ready")}<br />
            {t("direct.field.makerState")}: {shortenAddress(prepared.details.makerStateAddress ?? "", 6, 6)}<br />
            {prepared.byteLength} · {shortenAddress(prepared.recentBlockhash, 6, 6)}
          </p>}
    {outcome
      ? <p className="direct-status" data-level={outcomeLevel}
        role={outcome.status === "structurally-valid-unverified" ? "status" : "alert"}>
        {outcome.status === "rejected" ? t("direct.wallet.rejected")
          : outcome.status === "unsupported-wallet" ? t("direct.wallet.unsupported")
            : outcome.status === "structurally-valid-unverified" ? t("direct.prepare.structurallyValid")
              : outcome.message}
        {outcome.inspection ? <><br />{shortenAddress(outcome.inspection.signature ?? "", 10, 10)}</> : null}
      </p>
      : null}
    <p className="direct-note">{t("direct.notice")}</p>
  </section>;
}
