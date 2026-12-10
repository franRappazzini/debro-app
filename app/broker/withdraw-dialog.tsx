"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useTransfer, useWalletActions } from "@privy-io/react-auth";
import { Button, IconButton, Input, KeyValueList, StateMessage } from "@/components/ui";
import { getI18n } from "@/lib/i18n/index.mts";
import { exactAmount, destinationState, parseAmount, amountWithin, parseTransferAttempt, transferAttemptKey,
  transferChain, transferIdentifiers, withTimeout, withdrawActionStatus, withdrawActionTerminal,
  type TransferAttempt, type WithdrawActionStatus, type WithdrawAsset } from "@/lib/portfolio/transfer-preview.mts";
import { isPrivySigningCancellation } from "@/lib/transactions/privy-signing.mts";

export type WithdrawIssue = "amount" | "destination" | "self" | "asset" | "changed" | "session" | "wallet" |
  "balance" | "busy" | "unavailable" | "cancelled" | "failed";

type Result = { id: string; status: WithdrawActionStatus };
const providerTimeoutMs = 15_000;

const uuid = () => {
  if (typeof globalThis.crypto?.randomUUID !== "function") throw new Error("identifier-unavailable");
  return globalThis.crypto.randomUUID();
};

/**
 * Minimal app-side input for Privy's transfer wallet action. Privy owns the
 * financial workflow (signing, submission, fee handling and status); this form
 * only selects the exact asset, amount and destination, which the action API
 * requires as parameters. There is no native transfer modal in the SDK.
 */
export default function WithdrawDialog({ address, walletId, assets, recheck, onExit }: {
  address: string;
  walletId: string;
  assets: readonly WithdrawAsset[];
  recheck: (input: { key: string; atoms: string }) => Promise<"ok" | "session" | "wallet" | "balance" | "busy" | "unavailable">;
  onExit: (outcome: { refreshPortfolio: boolean }) => void;
}) {
  const { t } = getI18n();
  const heading = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const mounted = useRef(true);
  const busy = useRef(false);
  const started = useRef(false);
  // A non-cancelled provider error may still have created an action, so exit
  // refreshes conservatively unless the user cancelled before signing.
  const refreshOnExit = useRef(false);
  const [assetKey, setAssetKey] = useState(assets[0]?.key ?? "");
  const [amount, setAmount] = useState("");
  const [destination, setDestination] = useState("");
  const [issue, setIssue] = useState<WithdrawIssue>();
  const [submitting, setSubmitting] = useState(false);
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<Result>();
  const { transfer } = useTransfer();
  const { getAction, listActions } = useWalletActions();

  const asset = assets.find(item => item.key === assetKey);
  const parsed = asset ? parseAmount(amount, asset.decimals) : null;
  const amountValid = asset !== undefined && amountWithin(parsed, asset.availableAtoms);
  const destinationCheck = destinationState(destination, address);

  const readAttempt = (): TransferAttempt | null => {
    try { return parseTransferAttempt(sessionStorage.getItem(transferAttemptKey(address))); } catch { return null; }
  };
  const writeAttempt = useCallback((value: TransferAttempt | null) => {
    try {
      if (value) sessionStorage.setItem(transferAttemptKey(address), JSON.stringify(value));
      else sessionStorage.removeItem(transferAttemptKey(address));
    } catch { /* Private browsing can disable storage; identity is then dialog-local. */ }
  }, [address]);
  // A stored non-terminal attempt is never silently replaced by a new one.
  const [resume, setResume] = useState<TransferAttempt | null>(readAttempt);
  const submittable = asset !== undefined && amountValid && destinationCheck === "ok" && !submitting && !resume;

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

  // One provider read for a stored attempt. true: an action was found or
  // checked; false: the action list succeeded and has no matching action;
  // undefined: the provider could not be read.
  const reconcile = useCallback(async (attempt: TransferAttempt): Promise<boolean | undefined> => {
    setChecking(true);
    try {
      let next = attempt;
      if (attempt.actionId) {
        const status = withdrawActionStatus(await withTimeout(getAction(walletId, attempt.actionId), providerTimeoutMs));
        if (!status) return undefined;
        next = { ...attempt, status };
      } else {
        const page = await withTimeout(listActions(walletId, { type: "transfer", limit: 25 }), providerTimeoutMs);
        if (!Array.isArray(page?.data)) return undefined;
        const match = page.data.find(item => typeof item === "object" && item !== null &&
          "reference_id" in item && item.reference_id === attempt.referenceId);
        // No matching action is not proof that nothing was submitted. Keep the
        // attempt and allow another status check; never resubmit or discard.
        if (!match) return false;
        const id = typeof match.id === "string" && match.id.length > 0 ? match.id : undefined;
        if (!id) return undefined;
        const status = withdrawActionStatus(match);
        next = { ...attempt, actionId: id, ...(status ? { status } : {}) };
      }
      if (!mounted.current) return undefined;
      if (next.status && withdrawActionTerminal(next.status)) { writeAttempt(null); setResume(null); return true; }
      writeAttempt(next);
      setResume(next);
      return true;
    } catch {
      return undefined;
    } finally {
      if (mounted.current) setChecking(false);
    }
  }, [walletId, getAction, listActions, writeAttempt]);

  // One reconciliation read per open, only when a stored attempt exists.
  useEffect(() => {
    if (started.current || !resume) return;
    started.current = true;
    // A stored attempt may already have moved funds or may still settle.
    refreshOnExit.current = true;
    void reconcile(resume);
  }, [resume, walletId, getAction, listActions, reconcile]);

  const close = () => {
    if (submitting) return;
    onExit({ refreshPortfolio: result !== undefined || refreshOnExit.current });
  };

  async function send(request: TransferAttempt) {
    if (busy.current || submitting) return;
    busy.current = true;
    setSubmitting(true);
    setIssue(undefined);
    try {
      const checked = await recheck({ key: request.key, atoms: request.atoms });
      if (!mounted.current) return;
      if (checked !== "ok") { setIssue(checked); return; }
      // Persist identity before the provider call: an ambiguous response keeps
      // this exact request identity for later status reconciliation.
      writeAttempt(request);
      const response = await transfer(walletId, {
        amount: request.amount,
        source: { ...request.source, chain: transferChain },
        destination: { address: request.destination },
        nonce: request.nonce,
        reference_id: request.referenceId,
      });
      if (!mounted.current) return;
      const status = withdrawActionStatus(response) ?? "pending";
      const id = typeof response === "object" && response !== null && "id" in response && typeof response.id === "string" ? response.id : undefined;
      refreshOnExit.current = true;
      if (!id) {
        if (withdrawActionTerminal(status)) writeAttempt(null);
        else writeAttempt({ ...request, status });
        setResume(withdrawActionTerminal(status) ? null : { ...request, status });
        setIssue("failed");
        return;
      }
      if (withdrawActionTerminal(status)) writeAttempt(null);
      else writeAttempt({ ...request, actionId: id, status });
      setResume(null);
      setResult({ id, status });
    } catch (error) {
      if (!mounted.current) return;
      const cancelled = isPrivySigningCancellation(error);
      if (cancelled) {
        // A provider-reported cancellation is treated as a definitive rejection,
        // but only an action-list read can confirm no action exists. If that read
        // fails, keep the identity and block a new attempt.
        const found = await reconcile(request);
        if (found === false) { writeAttempt(null); setResume(null); }
        else if (found === undefined) setResume(request);
      } else {
        refreshOnExit.current = true;
        // Keep the exact request identity visible. A new attempt stays blocked
        // until the provider status definitively resolves this one.
        setResume(request);
      }
      setIssue(cancelled ? "cancelled" : "failed");
      if (!cancelled) console.warn("[transfer]", "provider-failed");
    } finally {
      busy.current = false;
      if (mounted.current) setSubmitting(false);
    }
  }

  const submit = () => {
    if (!asset || !parsed || !submittable) return;
    let identifiers;
    try { identifiers = transferIdentifiers(uuid); } catch { setIssue("unavailable"); return; }
    void send({ key: asset.key, symbol: asset.symbol, atoms: parsed, amount: exactAmount(parsed, asset.decimals),
      decimals: asset.decimals, source: asset.source, destination: destination.trim(), ...identifiers });
  };

  const issueText = issue === "amount" ? t("wallet.withdrawAmountInvalid")
    : issue === "destination" ? t("wallet.withdrawDestinationInvalid")
    : issue === "self" ? t("wallet.withdrawDestinationSelf")
    : issue === "asset" ? t("wallet.withdrawAssetUnavailable")
    : issue === "changed" ? t("wallet.withdrawChanged")
    : issue === "session" ? t("wallet.withdrawSessionChanged")
    : issue === "wallet" ? t("wallet.withdrawAssociationInvalid")
    : issue === "balance" ? t("wallet.withdrawAmountInvalid")
    : issue === "busy" ? t("wallet.withdrawPendingOrder")
    : issue === "unavailable" ? t("wallet.withdrawProviderUnavailable")
    : issue === "cancelled" ? t("wallet.withdrawCancelled")
    : issue === "failed" ? t("wallet.withdrawFailed") : undefined;

  return <dialog ref={dialog} className="broker-modal withdraw-dialog" aria-labelledby={heading}
    onCancel={event => { event.preventDefault(); close(); }}>
    <div className="withdraw-dialog__body">
      <div className="withdraw-dialog__header">
        <h2 id={heading}>{t("wallet.withdraw.title")}</h2>
        {!submitting && <IconButton icon="close" label={t("designSystem.close")} onClick={close} />}
      </div>
      {result ? <>
        <StateMessage kind={result.status === "pending" || result.status === "succeeded" ? "info" : "error"}
          title={result.status === "succeeded" ? t("wallet.withdrawSucceeded")
            : result.status === "pending" ? t("wallet.withdrawPending")
            : result.status === "rejected" ? t("wallet.withdrawRejected") : t("wallet.withdrawActionFailed")} />
        <KeyValueList items={[
          { label: t("wallet.withdrawActionId"), value: <span className="withdraw-dialog__address">{result.id}</span> },
          { label: t("wallet.withdrawStatus"), value: result.status === "pending" ? t("wallet.withdrawStatusPending")
            : result.status === "succeeded" ? t("wallet.withdrawStatusSucceeded")
            : result.status === "rejected" ? t("wallet.withdrawStatusRejected") : t("wallet.withdrawStatusFailed") },
        ]} />
        {result.status === "pending" && <p className="withdraw-dialog__note">{t("wallet.withdrawPendingNote")}</p>}
        <Button fullWidth onClick={close}>{t("wallet.withdrawClose")}</Button>
      </> : resume ? <>
        <StateMessage kind={resume.actionId ? "info" : "error"} title={resume.actionId
          ? t("wallet.withdrawPending") : t("wallet.withdrawUnresolved")} />
        <KeyValueList items={[
          { label: t("wallet.withdrawAsset"), value: resume.symbol },
          { label: t("wallet.withdrawAmount"), value: `${resume.amount} ${resume.symbol}` },
          { label: t("wallet.withdrawDestination"), value: <span className="withdraw-dialog__address">{resume.destination}</span> },
          ...(resume.actionId ? [{ label: t("wallet.withdrawActionId"), value: <span className="withdraw-dialog__address">{resume.actionId}</span> },
            { label: t("wallet.withdrawStatus"), value: resume.status === "pending" ? t("wallet.withdrawStatusPending")
              : resume.status === "succeeded" ? t("wallet.withdrawStatusSucceeded")
              : resume.status === "rejected" ? t("wallet.withdrawStatusRejected")
            : resume.status === "failed" ? t("wallet.withdrawStatusFailed") : t("wallet.withdrawStatusUnknown") }] : []),
        ]} />
        {issueText && <StateMessage kind="error" title={issueText} />}
        <Button variant="secondary" fullWidth disabled={checking} onClick={() => void reconcile(resume)}>{t("wallet.withdrawCheckAgain")}</Button>
        <Button variant="secondary" fullWidth onClick={close}>{t("wallet.withdrawClose")}</Button>
      </> : <>
        {assets.length === 0 ? <StateMessage kind="unavailable" title={t("wallet.withdrawAssetUnavailable")} /> : <>
          <label className="withdraw-dialog__field">
            <span>{t("wallet.withdrawAsset")}</span>
            <select value={assetKey} disabled={submitting}
              onChange={event => { setAssetKey(event.target.value); setAmount(""); setIssue(undefined); }}>
              {assets.map(item => <option key={item.key} value={item.key}>{`${item.symbol} · ${exactAmount(item.availableAtoms, item.decimals)}`}</option>)}
            </select>
          </label>
          {!asset ? <StateMessage kind="unavailable" title={t("wallet.withdrawChanged")} /> : <>
            <p className="withdraw-dialog__available">{t("wallet.withdrawAvailable")}: {exactAmount(asset.availableAtoms, asset.decimals)} {asset.symbol}</p>
            <Input id={`${heading}-amount`} label={t("wallet.withdrawAmount")} inputMode="decimal" autoComplete="off"
              value={amount} disabled={submitting}
              onChange={event => { setAmount(event.target.value); setIssue(undefined); }}
              trailing={asset.key === "sol" ? undefined : <button type="button" className="withdraw-dialog__max" disabled={submitting}
                onClick={() => { setAmount(exactAmount(asset.availableAtoms, asset.decimals)); setIssue(undefined); }}>{t("wallet.withdrawMax")}</button>} />
            {asset.key === "sol" && <p className="withdraw-dialog__note">{t("wallet.withdrawSolFeeNote")}</p>}
            <Input id={`${heading}-destination`} label={t("wallet.withdrawDestination")} autoComplete="off" spellCheck={false}
              value={destination} disabled={submitting}
              onChange={event => { setDestination(event.target.value); setIssue(undefined); }} />
            {amount.length > 0 && !amountValid && <p className="withdraw-dialog__note" role="status">{t("wallet.withdrawAmountInvalid")}</p>}
            {destination.length > 0 && destinationCheck !== "ok" && <p className="withdraw-dialog__note" role="status">{destinationCheck === "self" ? t("wallet.withdrawDestinationSelf") : t("wallet.withdrawDestinationInvalid")}</p>}
          </>}
        </>}
        {issueText && <StateMessage kind="error" title={issueText} />}
        <Button fullWidth loading={submitting} disabled={!submittable} onClick={submit}>{t("wallet.withdrawSubmit")}</Button>
      </>}
    </div>
  </dialog>;
}
