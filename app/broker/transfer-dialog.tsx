"use client";

import { useCallback, useEffect, useEffectEvent, useId, useRef, useState } from "react";
import { getBase58Decoder } from "@solana/kit";
import { useModalStatus, useTransfer, useWalletActions } from "@privy-io/react-auth";
import { useSignTransaction, type ConnectedStandardSolanaWallet } from "@privy-io/react-auth/solana";
import { Button, Icon, IconButton, Input, StateMessage } from "@/components/ui";
import { getI18n } from "@/lib/i18n/index.mts";
import { abbreviateAddress, destinationState, exactAmount, parseTransferAttempt,
  transferAttemptKey, transferChain, transferIdentifiers, transferPollBudgetMs, transferPollDelay,
  uiAmountToAtoms, withdrawActionStatus, withdrawActionTerminal, withTimeout,
  type TransferAttempt, type WithdrawActionStatus, type WithdrawAsset } from "@/lib/portfolio/transfer-preview.mts";
import { isPrivySigningCancellation } from "@/lib/transactions/privy-signing.mts";
import TransactionSignatureLink from "./transaction-signature-link";

export type TransferIssue = "amount" | "destination" | "self" | "asset" | "changed" | "session" | "wallet" |
  "balance" | "busy" | "unavailable" | "cancelled" | "failed" | "disconnected" | "expired" | "unsupported" |
  "extension" | "lamports" | "signing" | "fee" | "feeUnavailable" | "notSubmitted";

type Outcome =
  | { kind: "success"; signature?: string }
  | { kind: "pending"; timedOut: boolean }
  | { kind: "failed"; expired?: boolean }
  | { kind: "cancelled" }
  | { kind: "rejected" }
  | { kind: "unresolved" };

type Completed = { amount: string; symbol: string; destination: string; signature?: string };
type Prepared = { feeLamports: string; rentLamports: string; createDestinationAta: boolean };
const providerTimeoutMs = 15_000;

class TransferRequestError extends Error {
  readonly code: string;
  constructor(code: string) { super(code); this.code = code; }
}

async function transferRequest(body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const response = await fetch("/api/trading/transfer", { method: "POST", credentials: "same-origin",
    headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(30_000) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new TransferRequestError(typeof data?.error === "string" ? data.error : "unavailable");
  return data;
}

// Wallet responses can come from another realm (iframe or extension), where
// instanceof Uint8Array is false even though the bytes are valid.
function isByteArray(value: unknown): value is Uint8Array {
  return value instanceof Uint8Array ||
    ArrayBuffer.isView(value) && (value as { BYTES_PER_ELEMENT?: number }).BYTES_PER_ELEMENT === 1;
}

/**
 * The fee payer is the only signer and occupies the first signature slot, so a
 * signed packet's identity is known before any server response. Persisting it
 * lets a lost submit response reconcile by signature instead of history scan.
 */
function packetSignature(bytes: Uint8Array): string | null {
  if (bytes.length < 65 || bytes[0] !== 1) return null;
  return getBase58Decoder().decode(bytes.subarray(1, 65));
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}
function base64ToBytes(value: string): Uint8Array {
  return Uint8Array.from(atob(value), character => character.charCodeAt(0));
}

const uuid = () => {
  if (typeof globalThis.crypto?.randomUUID !== "function") throw new Error("identifier-unavailable");
  return globalThis.crypto.randomUUID();
};

/**
 * One transfer interface for embedded and external source wallets. Embedded
 * wallets use Privy's transfer wallet action for supported assets; every other
 * combination uses a reviewed Solana packet signed by the connected wallet and
 * submitted by the server. Provider status is polled with bounded backoff.
 */
export default function TransferDialog({ address, walletId, connectedWallet, reconnect, assets, recheck, onSettled, onExit }: {
  address: string;
  walletId: string | null;
  connectedWallet: ConnectedStandardSolanaWallet | null;
  reconnect: () => void;
  assets: readonly WithdrawAsset[];
  recheck: (input: { key: string; atoms: string }) => Promise<"ok" | "session" | "wallet" | "balance" | "busy" | "unavailable">;
  onSettled: (input: { key: string; atoms: string }) => void;
  onExit: (outcome: { refreshPortfolio: boolean }) => void;
}) {
  const { locale, t } = getI18n();
  const heading = useId();
  const assetSearchId = `${heading}-asset-search`;
  const dialog = useRef<HTMLDialogElement>(null);
  const mounted = useRef(true);
  const busyRef = useRef(false);
  const settled = useRef(false);
  const signedOutcome = useRef(false);
  const started = useRef(false);
  const [assetKey, setAssetKey] = useState(assets[0]?.key ?? "");
  const [assetPickerOpen, setAssetPickerOpen] = useState(false);
  const [assetQuery, setAssetQuery] = useState("");
  const assetTrigger = useRef<HTMLButtonElement>(null);
  const returnToAssetTrigger = useRef(false);
  const [amount, setAmount] = useState("");
  const [destination, setDestination] = useState("");
  const [issue, setIssue] = useState<TransferIssue>();
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  const [polling, setPolling] = useState(false);
  const [attempt, setAttempt] = useState<TransferAttempt | null>(() => {
    try { return parseTransferAttempt(sessionStorage.getItem(transferAttemptKey(address))); } catch { return null; }
  });
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [completed, setCompleted] = useState<Completed | null>(null);
  const [prepared, setPrepared] = useState<Prepared | null>(null);
  const [finalizing, setFinalizing] = useState(false);
  // A terminal reconciliation result is final for this attempt; a late
  // concurrent read must never overwrite it with a stale pending state.
  const terminal = useRef(false);
  const checkingRef = useRef(false);
  const { transfer } = useTransfer();
  const { getAction, listActions } = useWalletActions();
  const { signTransaction } = useSignTransaction();
  const { isOpen: privyModalOpen } = useModalStatus();
  const modalOpen = useRef(false);
  const suspended = useRef(false);
  useEffect(() => { modalOpen.current = privyModalOpen; }, [privyModalOpen]);

  const asset = assets.find(item => item.key === assetKey);
  const path = walletId !== null && asset !== undefined && asset.kind !== "token-2022" && !asset.scaled ? "privy" : "standard";
  const needsReconnect = path === "standard" && connectedWallet === null;
  const rawAtoms = asset ? uiAmountToAtoms(amount, asset) : null;
  const destinationCheck = destinationState(destination, address);
  const canSubmit = asset !== undefined && rawAtoms !== null && destinationCheck === "ok" && !busy &&
    !attempt && !completed && !outcome && !needsReconnect;
  const choosingAsset = assetPickerOpen && !busy && !attempt && !completed && !outcome;

  useEffect(() => {
    if (choosingAsset) document.getElementById(assetSearchId)?.focus();
    else if (returnToAssetTrigger.current) {
      returnToAssetTrigger.current = false;
      assetTrigger.current?.focus();
    }
  }, [assetSearchId, choosingAsset]);

  useEffect(() => {
    const node = dialog.current;
    const viewport = window.visualViewport;
    if (!node || !viewport) return;
    const fit = () => {
      node.style.setProperty("--broker-modal-height", `${viewport.height}px`);
      node.style.setProperty("--broker-modal-offset", `${viewport.offsetTop}px`);
    };
    fit();
    viewport.addEventListener("resize", fit);
    viewport.addEventListener("scroll", fit);
    return () => {
      viewport.removeEventListener("resize", fit);
      viewport.removeEventListener("scroll", fit);
    };
  }, []);

  const writeAttempt = useCallback((value: TransferAttempt | null) => {
    try {
      if (value) sessionStorage.setItem(transferAttemptKey(address), JSON.stringify(value));
      else sessionStorage.removeItem(transferAttemptKey(address));
    } catch { /* Private browsing can disable storage; identity is then dialog-local. */ }
  }, [address]);

  useEffect(() => {
    mounted.current = true;
    const node = dialog.current!;
    const focused = document.activeElement;
    node.showModal();
    return () => {
      mounted.current = false;
      node.close();
      if (focused instanceof HTMLElement && focused.isConnected) focused.focus();
    };
  }, []);

  // The wallet approval owns the top layer while it is open; the transfer
  // dialog steps out so a native signing prompt is never nested inside it.
  const show = () => {
    const node = dialog.current;
    if (!node || node.open) return;
    try { node.showModal(); } catch { /* The page moved on. */ }
  };
  const suspendDialog = () => { suspended.current = true; try { dialog.current?.close(); } catch { /* Already closed. */ } };
  const resumeDialog = () => {
    if (!modalOpen.current) { suspended.current = false; show(); }
    // Otherwise the modal-close effect resumes only after Privy's prompt is gone.
  };
  useEffect(() => {
    if (!privyModalOpen && suspended.current) { suspended.current = false; show(); }
  }, [privyModalOpen]);

  const finish = useCallback((current: TransferAttempt, next: Outcome) => {
    if (terminal.current && next.kind !== "success" && next.kind !== "failed" && next.kind !== "rejected") return;
    if (next.kind === "success" || next.kind === "failed" || next.kind === "rejected") terminal.current = true;
    if (next.kind === "success") setCompleted({ amount: `${current.amount} ${current.symbol}`, symbol: current.symbol,
      destination: current.destination, ...(current.signature ? { signature: current.signature } : {}) });
    setOutcome(next);
    setPolling(false);
    if (next.kind === "success" || next.kind === "failed" || next.kind === "rejected") {
      writeAttempt(null);
      setAttempt(null);
    }
    if (next.kind === "success" && !settled.current) {
      settled.current = true;
      onSettled({ key: current.key, atoms: current.atoms });
    }
  }, [onSettled, writeAttempt]);

  const reconcile = useCallback(async function reconcileAttempt(current: TransferAttempt): Promise<Outcome> {
    const finishWith = (next: Outcome) => { finish(current, next); return next; };
    try {
      if (current.mode === "privy") {
        if (walletId === null) return finishWith({ kind: "unresolved" });
        let status: WithdrawActionStatus | null = current.status ?? null;
        let actionId = current.actionId;
        if (actionId) {
          const response = await withTimeout(getAction(walletId, actionId), providerTimeoutMs);
          status = withdrawActionStatus(response) ?? status;
        } else {
          const page = await withTimeout(listActions(walletId, { type: "transfer", limit: 25 }), providerTimeoutMs);
          const match = Array.isArray(page?.data) ? page.data.find(item => typeof item === "object" && item !== null &&
            "reference_id" in item && item.reference_id === current.referenceId) : undefined;
          if (match) {
            if (typeof match.id === "string" && match.id.length > 0) actionId = match.id;
            status = withdrawActionStatus(match) ?? status;
          }
        }
        const next = { ...current, ...(actionId ? { actionId } : {}), ...(status ? { status } : {}) };
        if (withdrawActionTerminal(status)) {
          return finishWith(status === "succeeded" ? { kind: "success" } : status === "rejected" ? { kind: "rejected" } : { kind: "failed" });
        }
        writeAttempt(next);
        setAttempt(next);
        return status === "pending" ? { kind: "pending", timedOut: false } : { kind: "unresolved" };
      }
      if (current.signature) {
        const result = await transferRequest({ action: "status", wallet: address, signature: current.signature,
          ...(current.blockhash ? { blockhash: current.blockhash } : {}),
          ...(current.lastValidBlockHeight ? { lastValidBlockHeight: current.lastValidBlockHeight } : {}) });
        const status = typeof result.status === "string" ? result.status : "";
        if (status === "succeeded") return finishWith({ kind: "success", signature: current.signature });
        if (status === "failed") return finishWith({ kind: "failed" });
        if (status === "expired") return finishWith({ kind: "failed", expired: true });
        return { kind: "pending", timedOut: false };
      }
      const result = await transferRequest({ action: "reconcile", wallet: address, transaction: current.transaction,
        firstSlot: current.firstSlot, ...(current.lastValidBlockHeight ? { lastValidBlockHeight: current.lastValidBlockHeight } : {}) });
      if (typeof result.signature === "string") {
        const next = { ...current, signature: result.signature };
        writeAttempt(next);
        setAttempt(next);
        return await reconcileAttempt(next);
      }
      if (result.scanned === true && result.expired === true) return finishWith({ kind: "failed", expired: true });
      return { kind: "unresolved" };
    } catch {
      // An unreadable provider keeps the identity and blocks a new attempt.
      return { kind: "unresolved" };
    }
  }, [address, finish, getAction, listActions, walletId, writeAttempt]);

  const pollKey = attempt === null ? null : `${attempt.mode}:${attempt.actionId ?? attempt.signature ?? attempt.referenceId}`;
  // Reads the latest attempt without making the polling effect restart on
  // every status update (which would reset its foreground budget).
  const pollOnce = useEffectEvent(async (): Promise<Outcome | null> => attempt === null ? null : reconcile(attempt));

  // One reconciliation read on open for a stored attempt, then bounded polling.
  // Attempts created by this session are driven by submit instead.
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void pollOnce().then(next => {
      if (!mounted.current || !next) return;
      setOutcome(next);
      if (next.kind === "pending" || next.kind === "unresolved") setPolling(true);
    });
  }, []);

  // Foreground polling only: closing the dialog unmounts this effect and
  // stops every timer. The attempt identity stays persisted for reopen.
  useEffect(() => {
    if (!polling || pollKey === null) return;
    let cancelled = false;
    let timer: number | undefined;
    let step = 0;
    const startedAt = Date.now();
    const run = async () => {
      if (cancelled) return;
      const next = await pollOnce();
      if (cancelled || !mounted.current || !next || terminal.current) return;
      setOutcome(next);
      if (next.kind !== "pending" && next.kind !== "unresolved") return;
      if (Date.now() - startedAt >= transferPollBudgetMs) {
        setPolling(false);
        if (next.kind === "pending") setOutcome({ kind: "pending", timedOut: true });
        return;
      }
      timer = window.setTimeout(run, transferPollDelay(step++));
    };
    timer = window.setTimeout(run, 0);
    return () => { cancelled = true; if (timer !== undefined) window.clearTimeout(timer); };
  }, [polling, pollKey]);

  const checkAgain = async () => {
    if (!attempt || checkingRef.current || terminal.current) return;
    checkingRef.current = true;
    setChecking(true);
    try {
      const next = await reconcile(attempt);
      if (!mounted.current || terminal.current) return;
      setOutcome(next);
      if (next.kind === "pending" || next.kind === "unresolved") setPolling(true);
    } finally { checkingRef.current = false; if (mounted.current) setChecking(false); }
  };

  const close = () => {
    if (busy) return;
    // A settled success already refreshed; a submitted-but-unresolved attempt
    // may have moved funds, so exit asks for one scoped refresh.
    // A pending or unresolved attempt may settle after close, so exit asks for
    // one scoped refresh unless the transfer already settled successfully.
    const refreshPortfolio = !settled.current && (attempt !== null || outcome?.kind === "failed" ||
      outcome?.kind === "unresolved" || outcome?.kind === "pending");
    onExit({ refreshPortfolio });
  };

  async function submit() {
    if (!asset || rawAtoms === null || !canSubmit || busyRef.current) return;
    busyRef.current = true;
    signedOutcome.current = false;
    terminal.current = false;
    setBusy(true);
    setIssue(undefined);
    setPrepared(null);
    // Scaled mints store the typed UI amount so reopening can re-derive the
    // same identity; unscaled mints store their canonical exact amount.
    const requestBase = { key: asset.key, symbol: asset.symbol, atoms: rawAtoms,
      amount: asset.scaled ? amount.trim() : exactAmount(rawAtoms, asset.decimals),
      decimals: asset.decimals, source: asset.source, destination: destination.trim() };
    let request: TransferAttempt | null = null;
    try {
      const checked = await recheck({ key: asset.key, atoms: rawAtoms });
      if (!mounted.current) return;
      if (checked !== "ok") { setIssue(checked); return; }
      if (path === "privy") {
        const identifiers = transferIdentifiers(uuid);
        const actionAttempt: TransferAttempt = { mode: "privy", ...requestBase, ...identifiers };
        request = actionAttempt;
        writeAttempt(actionAttempt);
        setAttempt(actionAttempt);
        suspendDialog();
        let response;
        try {
          response = await transfer(walletId!, { amount: actionAttempt.amount,
            source: { ...asset.source, chain: transferChain }, destination: { address: actionAttempt.destination },
            nonce: identifiers.nonce, reference_id: identifiers.referenceId });
        } finally { resumeDialog(); }
        if (!mounted.current) return;
        const status = withdrawActionStatus(response) ?? "pending";
        const id = typeof response === "object" && response !== null && "id" in response && typeof response.id === "string" ? response.id : undefined;
        const next = { ...request, ...(id ? { actionId: id } : {}), status };
        if (withdrawActionTerminal(status)) { finish(next, status === "succeeded" ? { kind: "success" } : status === "rejected" ? { kind: "rejected" } : { kind: "failed" }); }
        else { writeAttempt(next); setAttempt(next); setOutcome({ kind: "pending", timedOut: false }); setPolling(true); }
        return;
      }
      if (!connectedWallet) { setIssue("disconnected"); return; }
      // Fail closed when the wallet explicitly advertises no sign-only support;
      // the server validates the packet, so forcing signAndSend is not an option.
      const account = connectedWallet.standardWallet?.accounts?.find(item => item.address === address);
      if (account && !account.features.includes("solana:signTransaction")) { setIssue("signing"); return; }
      const preparedResponse = await transferRequest({ action: "prepare", wallet: address, assetKey: asset.key,
        amount, destination: requestBase.destination });
      const packet = preparedResponse.transfer as Record<string, unknown>;
      if (typeof packet?.transaction !== "string" || typeof packet?.messageCommitment !== "string" ||
          typeof packet?.blockhash !== "string" || typeof packet?.lastValidBlockHeight !== "string" ||
          typeof packet?.firstSlot !== "string") throw new TransferRequestError("unavailable");
      setPrepared({ feeLamports: String(packet.feeLamports ?? "0"), rentLamports: String(packet.rentLamports ?? "0"),
        createDestinationAta: packet.createDestinationAta === true });
      const packetAttempt: TransferAttempt = { mode: "standard", ...requestBase,
        transaction: packet.transaction, messageCommitment: packet.messageCommitment, blockhash: packet.blockhash,
        lastValidBlockHeight: packet.lastValidBlockHeight, firstSlot: packet.firstSlot,
        ...(asset.scaled ? { scaled: true, multiplier: asset.multiplier } : {}) };
      request = packetAttempt;
      writeAttempt(packetAttempt);
      setAttempt(packetAttempt);
      suspendDialog();
      let signed;
      try {
        signed = await signTransaction({ transaction: base64ToBytes(packet.transaction), wallet: connectedWallet, chain: "solana:mainnet" });
      } finally { resumeDialog(); }
      const bytes = signed?.signedTransaction;
      if (!isByteArray(bytes)) throw new TransferRequestError("failed");
      const localSignature = packetSignature(bytes);
      if (!localSignature) throw new TransferRequestError("failed");
      const signedAttempt: TransferAttempt = { ...packetAttempt, signature: localSignature };
      writeAttempt(signedAttempt);
      setAttempt(signedAttempt);
      setFinalizing(true);
      const submitted = await transferRequest({ action: "submit", wallet: address, assetKey: asset.key, amount,
        destination: requestBase.destination, signedTransaction: bytesToBase64(bytes) });
      if (typeof submitted.signature !== "string" || submitted.signature !== localSignature) {
        throw new TransferRequestError("changed_transfer");
      }
      const actualFee: unknown = submitted.feeLamports;
      if (typeof actualFee === "string") setPrepared(previous => ({ feeLamports: actualFee,
        rentLamports: previous?.rentLamports ?? "0", createDestinationAta: previous?.createDestinationAta ?? false }));
      if (submitted.submitted === false) {
        // Definitive: nothing reached the cluster (preflight or fee refusal).
        const reason = submitted.reason;
        writeAttempt(null);
        setAttempt(null);
        setIssue(reason === "fee_too_high" ? "fee" : reason === "fee_unavailable" ? "feeUnavailable"
          : reason === "preflight_failed" ? "notSubmitted" : "failed");
        setOutcome({ kind: "failed" });
        return;
      }
      setOutcome({ kind: "pending", timedOut: false });
      setPolling(true);
    } catch (error) {
      if (mounted.current) setFinalizing(false);
      if (!mounted.current) return;
      const cancelled = isPrivySigningCancellation(error);
      if (cancelled) {
        // A standard-wallet rejection produced no signature. For a Privy wallet
        // action the action may already exist, so only a successful action-list
        // read that shows no matching entry discards the identity.
        signedOutcome.current = true;
        setPolling(false);
        const actionAttempt = request?.mode === "privy" ? request : null;
        if (actionAttempt && walletId !== null) {
          try {
            const page = await withTimeout(listActions(walletId, { type: "transfer", limit: 25 }), providerTimeoutMs);
            if (!Array.isArray(page?.data)) throw new Error("unreadable");
            const match = page.data.find(item => typeof item === "object" && item !== null &&
              "reference_id" in item && item.reference_id === actionAttempt.referenceId);
            if (match) {
              const id = typeof match.id === "string" && match.id.length > 0 ? match.id : undefined;
              const status = withdrawActionStatus(match) ?? "pending";
              const next = { ...actionAttempt, ...(id ? { actionId: id } : {}), status };
              if (withdrawActionTerminal(status)) {
                finish(next, status === "succeeded" ? { kind: "success" } : status === "rejected" ? { kind: "rejected" } : { kind: "failed" });
              } else {
                writeAttempt(next); setAttempt(next); setOutcome({ kind: "pending", timedOut: false }); setPolling(true);
              }
              return;
            }
            writeAttempt(null);
            setAttempt(null);
            setOutcome({ kind: "cancelled" });
            setIssue("cancelled");
          } catch {
            setOutcome({ kind: "unresolved" });
          }
          return;
        }
        writeAttempt(null);
        setAttempt(null);
        setOutcome({ kind: "cancelled" });
      } else if (error instanceof TransferRequestError) {
        const code = error.code;
        setIssue(code === "invalid_amount" || code === "changed_balance" ? "balance"
          : code === "unsupported_extension" ? "extension"
          : code === "unsupported_asset" ? "unsupported"
          : code === "insufficient_lamports" ? "lamports"
          : code === "expired" ? "expired"
          : code === "fee_too_high" ? "fee"
          : code === "busy" ? "busy"
          : code === "changed_transfer" || code === "missing_signature" ? "changed" : "failed");
        // A packet whose signing result is unknown keeps its identity.
        if (request && !signedOutcome.current) setOutcome({ kind: "unresolved" });
      } else {
        setIssue("failed");
        if (request) setOutcome({ kind: "unresolved" });
      }
      console.warn("[transfer]", cancelled ? "cancelled" : "provider-failed");
    } finally {
      busyRef.current = false;
      if (mounted.current) { setBusy(false); setFinalizing(false); }
    }
  }

  const issueFor = (code: TransferIssue | undefined) => code === "amount" || code === "balance" ? t("wallet.withdrawAmountInvalid")
    : code === "destination" ? t("wallet.withdrawDestinationInvalid")
    : code === "self" ? t("wallet.withdrawDestinationSelf")
    : code === "asset" || code === "unsupported" ? t("wallet.withdrawAssetUnavailable")
    : code === "extension" ? t("wallet.withdrawExtensionUnsupported")
    : code === "lamports" ? t("wallet.withdrawInsufficientSol")
    : code === "fee" ? t("wallet.withdrawFeeTooHigh")
    : code === "feeUnavailable" ? t("wallet.withdrawFeeUnavailable")
    : code === "notSubmitted" ? t("wallet.withdrawNotSubmitted")
    : code === "signing" ? t("wallet.withdrawWalletCannotSign")
    : code === "changed" ? t("wallet.withdrawChanged")
    : code === "session" ? t("wallet.withdrawSessionChanged")
    : code === "wallet" || code === "disconnected" ? t("wallet.withdrawAssociationInvalid")
    : code === "busy" ? t("wallet.withdrawPendingOrder")
    : code === "unavailable" ? t("wallet.withdrawProviderUnavailable")
    : code === "cancelled" ? t("wallet.withdrawCancelled")
    : code === "expired" ? t("wallet.withdrawExpired")
    : code === "failed" ? t("wallet.withdrawFailed") : undefined;
  const issueText = issueFor(issue);
  const formIssue = issueText && !outcome && <StateMessage kind="error" title={issueText} />;
  const searchTerm = assetQuery.trim().toLocaleLowerCase(locale);
  const matchingAssets = choosingAsset ? assets.filter(item =>
    item.symbol.toLocaleLowerCase(locale).includes(searchTerm) || item.name.toLocaleLowerCase(locale).includes(searchTerm)) : [];
  const leaveAssetPicker = () => {
    returnToAssetTrigger.current = true;
    setAssetPickerOpen(false);
  };

  return <dialog ref={dialog} className="broker-modal transfer-dialog" aria-labelledby={heading}
    onCancel={event => {
      event.preventDefault();
      if (choosingAsset) leaveAssetPicker();
      else close();
    }}>
    <div className="transfer-dialog__header">
      {choosingAsset && <IconButton icon="chevron-left" label={t("wallet.withdrawAssetBack")} onClick={leaveAssetPicker} />}
      <h2 id={heading}>{t("wallet.withdraw.title")}</h2>
      {!busy && <IconButton icon="close" label={t("designSystem.close")} onClick={close} />}
    </div>
    <div className="transfer-dialog__body" key={choosingAsset ? "picker" : "transfer"}>
      {completed && outcome?.kind === "success" ? <>
        <div className="transfer-dialog__success" role="status">
          <span className="transfer-dialog__successIcon" aria-hidden="true"><Icon name="check" size={28} /></span>
          <h3>{t("wallet.withdrawSucceeded")}</h3>
          <p className="transfer-dialog__amount">{completed.amount}</p>
          <p className="transfer-dialog__recipient">{t("wallet.withdrawRecipient")}: {abbreviateAddress(completed.destination)}</p>
        </div>
        <TransactionSignatureLink signature={completed.signature} cluster="mainnet" label={t("investment.transactionSignature")} />
        <Button fullWidth onClick={close}>{t("wallet.withdrawDone")}</Button>
      </> : outcome ? <>
        {outcome.kind === "pending" ? <>
          <StateMessage kind="info" title={outcome.timedOut ? t("wallet.withdrawStillPending") : t("wallet.withdrawPending")}
            description={outcome.timedOut ? t("wallet.withdrawPendingHint") : undefined} />
          {attempt && <div className="transfer-dialog__summary">
            <p>{attempt.amount} {attempt.symbol}</p>
            <p className="transfer-dialog__recipient">{t("wallet.withdrawRecipient")}: {abbreviateAddress(attempt.destination)}</p>
            {prepared && <p className="transfer-dialog__note">
              {t("wallet.withdrawFee")}: {exactAmount(prepared.feeLamports, 9)} SOL
              {prepared.createDestinationAta ? ` · ${t("wallet.withdrawRent")}: ${exactAmount(prepared.rentLamports, 9)} SOL` : ""}
            </p>}
          </div>}
          <Button variant="secondary" fullWidth disabled={checking} loading={polling}
            onClick={() => void checkAgain()}>{t("wallet.withdrawCheckAgain")}</Button>
          <Button variant="secondary" fullWidth onClick={close}>{t("wallet.withdrawClose")}</Button>
        </> : outcome.kind === "unresolved" ? <>
          <StateMessage kind="error" title={t("wallet.withdrawUnresolved")}
            description={t("wallet.withdrawUnresolvedHint")} />
          <Button variant="secondary" fullWidth disabled={checking} onClick={() => void checkAgain()}>{t("wallet.withdrawCheckAgain")}</Button>
          <Button variant="secondary" fullWidth onClick={close}>{t("wallet.withdrawClose")}</Button>
        </> : <>
          <StateMessage kind={outcome.kind === "failed" ? "error" : "info"}
            title={outcome.kind === "failed" ? (outcome.expired ? t("wallet.withdrawExpired") : issueText ?? t("wallet.withdrawActionFailed"))
              : outcome.kind === "rejected" ? t("wallet.withdrawRejected") : t("wallet.withdrawCancelled")} />
          <Button variant="secondary" fullWidth onClick={() => { terminal.current = false; setOutcome(null); setCompleted(null);
            setAttempt(null); setIssue(undefined); setPrepared(null); }}>
            {t("wallet.withdrawNewTransfer")}</Button>
          <Button variant="secondary" fullWidth onClick={close}>{t("wallet.withdrawClose")}</Button>
        </>}
      </> : attempt ? <>
        <StateMessage kind="loading" title={finalizing ? t("wallet.withdrawConfirming") : t("wallet.withdrawChecking")} />
        <div className="transfer-dialog__summary">
          <p>{attempt.amount} {attempt.symbol}</p>
          <p className="transfer-dialog__recipient">{t("wallet.withdrawRecipient")}: {abbreviateAddress(attempt.destination)}</p>
          {prepared && <p className="transfer-dialog__note">
            {t("wallet.withdrawFee")}: {exactAmount(prepared.feeLamports, 9)} SOL
            {prepared.createDestinationAta ? ` · ${t("wallet.withdrawRent")}: ${exactAmount(prepared.rentLamports, 9)} SOL` : ""}
          </p>}
        </div>
        {!finalizing && <Button variant="secondary" fullWidth disabled={checking}
          onClick={() => void checkAgain()}>{t("wallet.withdrawCheckAgain")}</Button>}
      </> : choosingAsset ? <>
        <Input id={assetSearchId} label={t("wallet.withdrawAssetSearch")}
          variant="filled" inputMode="search" autoComplete="off" leading={<Icon name="search" />}
          placeholder={t("wallet.withdrawAssetSearchPlaceholder")}
          value={assetQuery} onChange={event => setAssetQuery(event.target.value)} />
        {matchingAssets.length === 0 ? <p className="transfer-dialog__note" role="status">{t("broker.search.none")}</p> :
          <ul className="transfer-dialog__asset-list" role="list" aria-label={t("wallet.withdrawAsset")}>
            {matchingAssets.map(item => <li key={item.key}>
              <button type="button" className="transfer-dialog__asset-option" aria-pressed={item.key === assetKey}
                onClick={() => {
                  if (busyRef.current) return;
                  if (item.key !== assetKey) {
                    setAssetKey(item.key);
                    setAmount("");
                    setIssue(undefined);
                  }
                  leaveAssetPicker();
                }}>
                <span className="transfer-dialog__asset-identity">
                  <strong>{item.symbol}</strong>
                  {item.name !== item.symbol && <span>{item.name}</span>}
                </span>
                <span className="transfer-dialog__asset-balance"><span className="sr-only">{t("wallet.withdrawAvailable")} </span>{item.availableUi}</span>
              </button>
            </li>)}
          </ul>}
      </> : <>
        {assets.length === 0 ? <StateMessage kind="unavailable" title={t("wallet.withdrawAssetUnavailable")} /> : <>
          <div className="ds-field">
            <span className="ds-field__label" id={`${heading}-asset-label`}>{t("wallet.withdrawAsset")}</span>
            <button ref={assetTrigger} type="button" className="ds-input transfer-dialog__asset-trigger"
              data-variant="filled" data-disabled={busy ? "true" : undefined} disabled={busy}
              aria-labelledby={`${heading}-asset-label ${heading}-asset-value`}
              onClick={() => {
                if (busyRef.current) return;
                setAssetQuery("");
                setAssetPickerOpen(true);
              }}>
              <span id={`${heading}-asset-value`}>{asset?.symbol ?? t("wallet.withdrawAssetChoose")}</span>
              <Icon name="chevron-right" size={16} />
            </button>
          </div>
          {!asset ? <StateMessage kind="unavailable" title={t("wallet.withdrawChanged")} /> : needsReconnect ? <>
            <StateMessage kind="unavailable" title={t("wallet.withdrawReconnectTitle")} description={t("wallet.withdrawReconnectHint")} />
            <Button fullWidth onClick={reconnect}>{t("wallet.withdrawReconnect")}</Button>
          </> : <>
            <p className="transfer-dialog__available">{t("wallet.withdrawAvailable")}: <strong>{asset.availableUi} {asset.symbol}</strong></p>
            <Input id={`${heading}-amount`} label={t("wallet.withdrawAmount")} inputMode="decimal" autoComplete="off"
              variant="filled" value={amount} disabled={busy} placeholder="0"
              onChange={event => { setAmount(event.target.value); setIssue(undefined); }}
              trailing={<span className="transfer-dialog__affix">
                <span className="transfer-dialog__unit" title={asset.symbol}>{asset.symbol}</span>
                {asset.key !== "sol" && <button type="button" className="transfer-dialog__max" disabled={busy}
                  onClick={() => { setAmount(asset.availableUi); setIssue(undefined); }}>{t("wallet.withdrawMax")}</button>}
              </span>} />
            <Input id={`${heading}-destination`} label={t("wallet.withdrawDestination")} autoComplete="off" spellCheck={false}
              variant="filled" value={destination} disabled={busy}
              onChange={event => { setDestination(event.target.value); setIssue(undefined); }} />
            {amount.length > 0 && rawAtoms === null &&
              <p className="transfer-dialog__note" role="status">{t("wallet.withdrawAmountInvalid")}</p>}
            {destination.length > 0 && destinationCheck !== "ok" &&
              <p className="transfer-dialog__note" role="status">{destinationCheck === "self" ? t("wallet.withdrawDestinationSelf") : t("wallet.withdrawDestinationInvalid")}</p>}
            <p className="transfer-dialog__note">{asset.key === "sol" ? t("wallet.withdrawSolFeeNote") : t("wallet.withdrawTokenFeeNote")}</p>
          </>}
        </>}
        {formIssue}
        {assets.length > 0 && !needsReconnect && <Button fullWidth loading={busy} disabled={!canSubmit} onClick={() => void submit()}>
          {t("wallet.withdrawSubmit")}</Button>}
      </>}
    </div>
  </dialog>;
}
