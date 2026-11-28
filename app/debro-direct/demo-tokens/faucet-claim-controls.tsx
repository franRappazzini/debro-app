"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { usePrivy } from "@privy-io/react-auth";
import { getI18n } from "@/lib/i18n/index.mts";
import {
  claimTrackDelay, faucetClaimFailureCategory, faucetClaimFailureMessageKey, faucetClaimStateFor,
  faucetClaimView, type FaucetClaimAction, type FaucetClaimMode, type FaucetClaimState,
} from "@/lib/debro-direct/faucet/claim-view.mts";
import type { FaucetPayoutDiagnosticCode } from "@/lib/debro-direct/faucet/payout-diagnostics.mts";
import TransactionProgress, { type ProgressPhase } from "../transaction-progress";

type Props = { address: string; refreshBalances: () => void };

export default function FaucetClaimControls(props: Props) {
  const { user, getAccessToken } = usePrivy();
  if (!user) return null;
  const scope = `debro.direct.claim.${user.id}.${props.address}`;
  return <ClaimRequest key={scope} {...props} storageKey={scope} getToken={getAccessToken} />;
}

function readKey(scope: string) {
  try { return window.localStorage.getItem(scope); } catch { return null; }
}

function saveKey(scope: string, key: string) {
  try { window.localStorage.setItem(scope, key); } catch { /* keep the in-memory key */ }
}

function clearKey(scope: string) {
  try { window.localStorage.removeItem(scope); } catch { /* storage is optional */ }
}

function phaseFor(state: FaucetClaimState, busy: boolean, mode: FaucetClaimMode): ProgressPhase | null {
  // A busy read is always "confirming"; a busy resume only prepares, and a busy
  // claim may submit. Nothing else ever renders an active progress indicator.
  if (busy) return mode === "status" ? "confirming" : mode === "resume" ? "preparing" : "submitting";
  switch (state) {
    case "loading": return "preparing";
    case "pending": return "confirming";
    case "confirmed": return "success";
    case "failed":
    case "error": return "failure";
    // A reserved claim is idle, not "confirming": it has no transaction yet.
    default: return null;
  }
}

function actionLabel(action: FaucetClaimAction) {
  switch (action) {
    case "continue": return "direct.faucet.continueClaim" as const;
    case "check": return "direct.faucet.checkStatus" as const;
    default: return "direct.faucet.action" as const;
  }
}

function ClaimRequest({ address, storageKey, getToken, refreshBalances }: Props & {
  storageKey: string;
  getToken: () => Promise<string | null>;
}) {
  const { t } = getI18n();
  const [state, setState] = useState<FaucetClaimState>("loading");
  const [busy, setBusy] = useState(false);
  const [activeMode, setActiveMode] = useState<FaucetClaimMode>("status");
  const [autoPaused, setAutoPaused] = useState(false);
  // A hidden tab holds the schedule instead of consuming an attempt; becoming
  // visible again reschedules it. This keeps polling bounded and visible-only.
  const [hidden, setHidden] = useState(false);
  const [diagnostic, setDiagnostic] = useState<FaucetPayoutDiagnosticCode | null>(null);
  const request = useRef<AbortController | null>(null);
  const currentKey = useRef<string | null>(null);
  const autoChecks = useRef(0);
  const refreshRef = useRef(refreshBalances);
  useEffect(() => { refreshRef.current = refreshBalances; }, [refreshBalances]);

  // Only the read-only tracking loop rewinds the automatic budget. A new claim
  // attempt never inherits an exhausted schedule from a previous claim.
  const resetTracking = useCallback(() => {
    autoChecks.current = 0;
    setAutoPaused(false);
  }, []);

  const check = useCallback(async (mode: FaucetClaimMode, key: string | null) => {
    // One in-flight request at a time: automatic and manual checks can never
    // overlap, and a repeated click cannot double-submit.
    if (request.current) return;
    setActiveMode(mode);
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    try {
      const token = await getToken();
      if (controller.signal.aborted) return;
      if (!token) { setState("unauthorized"); return; }
      const response = await fetch("/api/debro-direct/faucet/claim", {
        method: "POST",
        cache: "no-store",
        credentials: "omit",
        signal: controller.signal,
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          ...(key ? { "Idempotency-Key": key } : {}),
        },
        body: JSON.stringify({ mode, wallet: address }),
      });
      const body = await response.json() as {
        state?: string; error?: string; diagnostic?: FaucetPayoutDiagnosticCode;
      };
      if (controller.signal.aborted) return;
      const next = faucetClaimStateFor(body, mode);
      setDiagnostic(body.diagnostic ?? null);
      setState(next);
      if (next === "confirmed") refreshRef.current();
      // A conflicting key is unrelated to this claim and cannot authorize a
      // transaction. A pending claim must be tracked, never re-reserved.
      if (body.error === "idempotency-key-conflict" || body.error === "claim-pending") {
        currentKey.current = null;
        clearKey(storageKey);
      }
      // A definitive failure releases any stored key so a later retry cannot
      // replay a terminal claim instead of creating the next eligible one.
      if (next === "failed") {
        currentKey.current = null;
        clearKey(storageKey);
      }
      // A recorded payout starts a fresh, bounded automatic window.
      if (next === "pending" && mode !== "status") resetTracking();
    } catch {
      if (!controller.signal.aborted) setState("error");
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(false);
      }
    }
  }, [address, getToken, storageKey, resetTracking]);

  useEffect(() => {
    const initialCheck = window.setTimeout(() => {
      currentKey.current = readKey(storageKey);
      void check("status", currentKey.current);
    }, 0);
    return () => {
      window.clearTimeout(initialCheck);
      request.current?.abort();
      request.current = null;
    };
  }, [check, storageKey]);

  // A recorded payout is tracked with read-only status requests on a bounded,
  // backed-off schedule. A reserved claim is never polled here: it has no
  // transaction to follow and is resumed explicitly by the user.
  useEffect(() => {
    if (state !== "pending") { autoChecks.current = 0; return; }
    if (busy || autoPaused || hidden) return;
    const delay = claimTrackDelay(autoChecks.current);
    if (delay === null) { setAutoPaused(true); return; }
    const timer = window.setTimeout(() => {
      if (request.current) return;
      autoChecks.current += 1;
      void check("status", currentKey.current);
    }, delay);
    return () => window.clearTimeout(timer);
  }, [state, busy, autoPaused, hidden, check]);

  // Returning to the tab reopens one bounded window instead of leaving the
  // claim paused forever; hiding pauses an in-flight schedule.
  useEffect(() => {
    if (typeof document === "undefined") return;
    const onVisibility = () => {
      const visible = document.visibilityState === "visible";
      setHidden(!visible);
      if (visible && autoPaused) resetTracking();
    };
    onVisibility();
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [autoPaused, resetTracking]);

  const claim = () => {
    if (request.current) return;
    switch (state) {
      // Same reservation identity: the server resumes the recorded claim.
      // No idempotency key is generated and no second reservation is created.
      case "reserved":
        void check("resume", null);
        return;
      case "error":
        // Outcome of the last write is unknown: only re-read the durable state.
        void check("status", currentKey.current);
        return;
      case "pending":
        resetTracking();
        void check("status", currentKey.current);
        return;
      default: {
        // Only a definitive failure or a fresh eligibility may reserve a payout.
        const key = state === "failed" || state === "confirmed"
          ? crypto.randomUUID()
          : (currentKey.current ?? crypto.randomUUID());
        saveKey(storageKey, key);
        currentKey.current = key;
        void check("claim", key);
        return;
      }
    }
  };

  const view = faucetClaimView({ state, busy, autoPaused });
  const phase = phaseFor(state, busy, activeMode);
  const message = busy && activeMode === "status"
    ? t("direct.faucet.state.checking")
    : busy && activeMode === "resume" ? t("direct.faucet.state.reserved")
      : busy && activeMode === "claim" ? t("direct.faucet.state.processing")
        : view.tone === "success" ? t("direct.success.demoTokensReceived")
          : t(view.messageKey);
  // Only a closed server diagnostic produces a recovery note; the raw code is
  // never shown, and a definitive failure without one keeps the plain copy.
  const recoveryKey = diagnostic === null
    ? null
    : faucetClaimFailureMessageKey(faucetClaimFailureCategory(diagnostic));
  const recoveryAlert = state !== "pending";

  return <>
    {phase
      ? <TransactionProgress phase={phase} context="faucet" message={message}
        longWait={view.longWait && !autoPaused} />
      : <p className="direct-status" role="status">{message}</p>}
    {recoveryKey && <p className="direct-note" {...(recoveryAlert
      ? { "data-level": "error", role: "alert" as const }
      : { role: "status" as const })}>{t(recoveryKey)}</p>}
    {view.action !== "none" && <div className="direct-actions">
      <button type="button" className="direct-button" disabled={busy} onClick={claim}>
        {t(actionLabel(view.action))}
      </button>
    </div>}
  </>;
}
