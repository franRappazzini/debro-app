"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { usePrivy } from "@privy-io/react-auth";
import { getI18n } from "@/lib/i18n/index.mts";
import TransactionProgress, { type ProgressPhase } from "../transaction-progress";

const copy = {
  loading: "direct.faucet.state.loadingClaim",
  ready: "direct.faucet.state.eligible",
  processing: "direct.faucet.state.processing",
  checking: "direct.faucet.state.checking",
  reserved: "direct.faucet.state.reserved",
  pending: "direct.faucet.state.pending",
  pendingPaused: "direct.faucet.state.pendingPaused",
  confirmed: "direct.faucet.state.success",
  failed: "direct.faucet.state.failed",
  cooldown: "direct.faucet.state.cooldown",
  limited: "direct.faucet.state.limited",
  unauthorized: "direct.faucet.state.unauthorized",
  error: "direct.faucet.state.error",
} as const;

type State = keyof typeof copy;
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

type Mode = "claim" | "resume" | "status";

function stateFor(body: { state?: string; error?: string }, mode: Mode): State {
  switch (body.state) {
    case "absent": return mode === "claim" ? "error" : "ready";
    case "reserved":
    case "pending":
    case "confirmed":
    case "failed": return body.state;
  }
  switch (body.error) {
    case "claim-pending": return "pending";
    case "cooldown":
    case "wallet-limit": return "cooldown";
    case "user-limit":
    case "global-budget": return "limited";
    case "unauthenticated":
    case "unauthorized-wallet": return "unauthorized";
    default: return "error";
  }
}

function phaseFor(state: State, busy: boolean, mode: Mode): ProgressPhase | null {
  if (state === "loading") return "preparing";
  if (state === "confirmed") return "success";
  if (state === "failed" || state === "error" || state === "cooldown" ||
    state === "limited" || state === "unauthorized") return "failure";
  if (busy && mode === "status") return "confirming";
  if (busy) return "submitting";
  if (state === "pending" || state === "reserved" || state === "processing" || state === "checking") return "confirming";
  return null;
}

function ClaimRequest({ address, storageKey, getToken, refreshBalances }: Props & {
  storageKey: string;
  getToken: () => Promise<string | null>;
}) {
  const { t } = getI18n();
  const [state, setState] = useState<State>("loading");
  const [busy, setBusy] = useState(false);
  const [activeMode, setActiveMode] = useState<Mode>("status");
  const [autoPaused, setAutoPaused] = useState(false);
  const request = useRef<AbortController | null>(null);
  const currentKey = useRef<string | null>(null);
  const autoChecks = useRef(0);
  const refreshRef = useRef(refreshBalances);
  useEffect(() => { refreshRef.current = refreshBalances; }, [refreshBalances]);

  const check = useCallback(async (mode: Mode, key: string | null) => {
    if (request.current) return;
    setActiveMode(mode);
    if (mode !== "status") setAutoPaused(false);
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
      const body = await response.json();
      if (controller.signal.aborted) return;
      const next = stateFor(body, mode);
      setState(next);
      if (next === "confirmed") refreshRef.current();
      // Keep the attempted key for an ambiguous HTTP outcome. A conflicting
      // key is unrelated to this claim and cannot authorize a new transaction.
      if (body.error === "idempotency-key-conflict" || body.error === "claim-pending") {
        currentKey.current = null;
        try { window.localStorage.removeItem(storageKey); } catch { /* storage is optional */ }
      }
    } catch {
      if (!controller.signal.aborted) setState("error");
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(false);
      }
    }
  }, [address, getToken, storageKey]);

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

  // A pending payout is reconciled with read-only status requests. Bound the
  // automatic checks so an unresolved claim never polls forever, and never
  // initiate a new claim from a timer, a reload or a transport retry.
  useEffect(() => {
    if (state !== "pending") autoChecks.current = 0;
  }, [state]);
  useEffect(() => {
    if (state !== "pending" || busy || autoChecks.current >= 8) return;
    const timer = window.setTimeout(() => {
      if (request.current) return;
      autoChecks.current += 1;
      if (autoChecks.current >= 8) setAutoPaused(true);
      void check("status", currentKey.current);
    }, 15_000);
    return () => window.clearTimeout(timer);
  }, [state, busy, check]);

  // When the user comes back to the tab, resume read-only tracking instead of
  // asking them to press a status button or starting a new payout.
  useEffect(() => {
    if (typeof document === "undefined") return;
    const resume = () => {
      if (document.visibilityState === "visible" && autoChecks.current >= 8) {
        autoChecks.current = 0;
        setAutoPaused(false);
      }
    };
    document.addEventListener("visibilitychange", resume);
    return () => document.removeEventListener("visibilitychange", resume);
  }, []);

  const claim = () => {
    if (request.current) return;
    if (state === "reserved") {
      void check("resume", null);
      return;
    }
    const key = state === "failed" || state === "confirmed"
      ? crypto.randomUUID()
      : (currentKey.current ?? crypto.randomUUID());
    saveKey(storageKey, key);
    currentKey.current = key;
    void check("claim", key);
  };

  const phase = phaseFor(state, busy, activeMode);
  const retryable = state === "failed" || state === "cooldown" || state === "limited" ||
    state === "unauthorized" || state === "error";
  const message = phase === "success" ? t("direct.success.demoTokensReceived")
    : phase === "failure" ? t(copy[state])
      : autoPaused && state === "pending" ? t(copy.pendingPaused)
        : busy && activeMode === "status" ? t(copy.checking) : null;
  return <>
    {phase && <TransactionProgress phase={phase} context="faucet" message={message}
      longWait={phase === "confirming" && state === "pending"}
      onRetry={retryable ? claim : undefined} />}
    {!phase && <p className="direct-status" role="status">{t(copy[state])}</p>}
    {!phase && state !== "loading" && <div className="direct-actions">
      <button type="button" className="direct-button" disabled={busy}
        onClick={claim}>{t("direct.faucet.action")}</button>
    </div>}
  </>;
}
