"use client";

import { usePrivy } from "@privy-io/react-auth";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { getI18n } from "@/lib/i18n/index.mts";
import { DIRECT_DSTOCK_MINT, isDevnetChain } from "@/lib/debro-direct/config.mts";
import {
  type DirectIntent, type Side, type TradeResult, type TradeReview,
} from "@/lib/debro-direct/trading-intent.mts";
import type { TradeHistoryEntry } from "@/lib/debro-direct/trading-ledger.mts";
import type { DirectMarketDTO, DirectOrderDTO, DirectSnapshotDTO } from "@/lib/debro-direct/types.mts";
import { formatAtomsDisplay, shortenAddress } from "@/lib/debro-direct/view.mts";
import {
  baseAtomsToStock, pricePerLotAtomsToPerStock, pricePerStockToPerLotAtoms,
  stockAmountToLots, tickDisplay, totalFromAtoms, type MarketUnits,
} from "@/lib/debro-direct/trading-units.mts";
import {
  canConfirmOrder, createIntent, displayedTotal, fillIntent, intentActionSide, reviewLabelKey,
  reviewPaysBase, selectionValues, sortBook, userActionSide, visibleCopyFeedback,
} from "@/lib/debro-direct/broker-order.mts";
import type { SignErrorCode, WalletCandidate } from "@/lib/debro-direct/wallet/contract.mts";
import type { DirectWalletState } from "@/lib/debro-direct/wallet/privy-adapter";
import { base64ToBytes } from "@/lib/debro-direct/wire.mts";
import TransactionProgress, { type ProgressPhase } from "./transaction-progress";

type ApiReply = {
  active: boolean;
  result: TradeResult | null;
  preview?: TradeReview;
  unsigned?: string;
  history?: readonly TradeHistoryEntry[];
  requiredSol?: string;
  availableSol?: string;
  error?: string;
};
const { t } = getI18n();

const errorKeys = {
  "unauthenticated": "direct.trade.authRequired",
  "unauthorized-wallet": "direct.trade.association",
  "insufficient-sol": "direct.insufficientSol",
  "INSUFFICIENT_TOKEN_BALANCE": "direct.trade.insufficientTokens",
  "MISSING_TOKEN_ACCOUNT": "direct.trade.setupNeeded",
  "MAKER_STATE_NOT_FOUND": "direct.trade.setupNeeded",
  "setup-required": "direct.trade.setupNeeded",
  "setup-complete": "direct.trade.setupDone",
  "invalid-price": "direct.form.invalidPriceIncrement",
  "amount-limit": "direct.trade.amountLimit",
  "daily-limit": "direct.trade.dailyLimit",
  "stale-order": "direct.form.staleSelection",
  "ORDER_NOT_FOUND": "direct.form.staleSelection",
  "ORDER_EXPIRED": "direct.form.staleSelection",
  "ORDER_NOT_FILLABLE": "direct.form.staleSelection",
  "INVALID_ORDER_QUANTITY": "direct.form.staleSelection",
  "trade-in-progress": "direct.trade.inProgress",
  "review-unavailable": "direct.trade.reviewExpired",
  "trading-disabled": "direct.trade.disabled",
  "simulation-failed": "direct.trade.simulationFailed",
} as const;

/** Only closed sign codes become UI copy; raw wallet/SDK text is never rendered. */
const signErrorKeys = {
  "unsupported-feature": "direct.wallet.unsupportedFeature",
  "unsupported-version": "direct.wallet.unsupportedVersion",
  "unsupported-network": "direct.wallet.unsupportedNetwork",
  "signer-mismatch": "direct.wallet.signerMismatch",
  "unexpected-response-shape": "direct.wallet.responseShape",
  "signature-count": "direct.wallet.signatureCount",
  "non-canonical-message": "direct.wallet.nonCanonicalMessage",
  "transaction-version": "direct.wallet.transactionVersion",
  "message-mismatch": "direct.wallet.messageMismatch",
  "malformed-response": "direct.wallet.malformedResponse",
  "invalid-signature": "direct.wallet.invalidSignature",
  "wallet-error": "direct.trade.walletError",
} as const satisfies Record<SignErrorCode, string>;

function errorText(error: unknown) {
  const code = error instanceof Error ? error.message : "";
  return t(errorKeys[code as keyof typeof errorKeys] ?? "direct.trade.unavailable");
}

const sideLabel = (side: Side) => t(side === "ask" ? "direct.form.sell" : "direct.form.buy");
const unitsOf = (market: DirectMarketDTO | undefined): MarketUnits | null => market ? {
  baseLotSize: market.baseLotSize, priceTick: market.priceTick,
  baseDecimals: market.baseDecimals, quoteDecimals: market.quoteDecimals,
} : null;

function operationLabel(intent: DirectIntent): string {
  if (intent.operation === "setup") return t("direct.success.accountReady");
  if (intent.operation === "cancel") return t("direct.trade.cancel");
  const actionSide = intentActionSide(intent);
  return t(actionSide ? reviewLabelKey(actionSide) : "direct.form.reviewBuy");
}

function successMessage(result: TradeResult): string {
  const operation = result.review.intent.operation;
  if (operation === "create") return t("direct.success.orderPlaced");
  if (operation === "fill") return t("direct.success.tradeExecuted");
  if (operation === "cancel") return t("direct.success.orderCanceled");
  return t("direct.success.accountReady");
}

/** A broker-style order book: separate asks/bids, price amounts and totals. */
export function DirectOrderBook({ orders, wallet, market, disabled, onSelect }: {
  orders: readonly DirectOrderDTO[] | null;
  wallet?: string;
  market?: DirectMarketDTO;
  disabled?: boolean;
  onSelect?: (order: DirectOrderDTO) => void;
}) {
  const units = unitsOf(market);
  const { asks, bids, spread } = sortBook(orders ?? [], units);
  const columns = <thead><tr>
    <th scope="col">{t("direct.table.price")}</th>
    <th scope="col">{t("direct.table.amount")}</th>
    <th scope="col">{t("direct.table.total")}</th>
  </tr></thead>;

  function table(rows: readonly DirectOrderDTO[], emptyKey: "direct.form.emptyAsks" | "direct.form.emptyBids") {
    if (rows.length === 0) return <p className="direct-note">{t(emptyKey)}</p>;
    return <table className="direct-table direct-bookTable">
      {columns}
      <tbody>{rows.map(order => {
        const price = units ? pricePerLotAtomsToPerStock(order.price, units) : null;
        const owned = Boolean(wallet && wallet === order.maker);
        const selectable = !disabled && Boolean(onSelect) && !owned;
        return <tr key={order.address} className={owned ? "direct-ownOrder" : undefined}>
          <td className={order.side === "ask" ? "direct-sell" : "direct-buy"}>
            {/* One native button per row: mouse and keyboard share a single handler. */}
            <button type="button" className="direct-rowButton" disabled={!selectable}
              aria-label={`${owned ? t("direct.trade.yourOrder") + " · " : ""}${sideLabel(order.side)} ${price ?? order.priceDisplay} ${order.remainingBase} ${t("direct.table.amount")}`}
              onClick={() => { if (selectable) onSelect?.(order); }}>
              {price ?? "—"}
              {owned && <span className="direct-ownBadge">{t("direct.trade.yourOrder")}</span>}
            </button>
          </td>
          <td className="direct-num">{order.remainingBase}</td>
          <td className="direct-num">{units ? totalFromAtoms(BigInt(order.price), BigInt(order.remainingLots), units) : order.remainingQuote}</td>
        </tr>;
      })}</tbody>
    </table>;
  }

  return <section className="direct-card direct-bookCard" aria-labelledby="direct-orders-title">
    <h2 id="direct-orders-title">{t("direct.section.orders")}</h2>
    {orders === null ? <p className="direct-status" role="status">{t("direct.error")}</p> : <>
      <h3 className="direct-bookHeading">{t("direct.section.asks")}</h3>
      {table(asks, "direct.form.emptyAsks")}
      <p className="direct-spread" aria-live="polite">
        {t("direct.table.spread")}: {spread ?? "—"} {t("direct.form.price")}
      </p>
      <h3 className="direct-bookHeading">{t("direct.section.bids")}</h3>
      {table(bids, "direct.form.emptyBids")}
    </>}
  </section>;
}

export function DirectTradingPanel({ wallet, sign, initial }: {
  wallet: WalletCandidate;
  sign: DirectWalletState["sign"];
  initial: DirectSnapshotDTO | null;
}) {
  const { getAccessToken } = usePrivy();
  const address = wallet.address;
  const devnet = wallet.chains.some(isDevnetChain);
  const [snapshot, setSnapshot] = useState<DirectSnapshotDTO | null>(null);
  const [snapshotError, setSnapshotError] = useState(false);
  const [reload, setReload] = useState(0);
  const [mode, setMode] = useState<"unknown" | "disabled" | "active">("unknown");
  const [trade, setTrade] = useState<TradeResult | null>(null);
  const [preview, setPreview] = useState<TradeReview | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [phase, setPhase] = useState<ProgressPhase | null>(null);
  const [progressMessage, setProgressMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const pollAttempts = useRef(0);
  const [pollEpoch, setPollEpoch] = useState(0);
  const [pollExhausted, setPollExhausted] = useState(false);
  const [side, setSide] = useState<Side>("bid");
  const [priceInput, setPriceInput] = useState("");
  const [amountInput, setAmountInput] = useState("");
  const [selected, setSelected] = useState<DirectOrderDTO | null>(null);
  const [history, setHistory] = useState<readonly TradeHistoryEntry[]>([]);
  const [tab, setTab] = useState<"open" | "history" | "balances">("open");
  const [copyFeedback, setCopyFeedback] = useState<{ address: string; state: "copied" | "error" } | null>(null);
  const running = useRef(false);
  const continuedSetup = useRef<string | null>(null);
  const mounted = useRef(false);
  const reviewHeading = useRef<HTMLHeadingElement>(null);
  const amountInputRef = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const units = unitsOf(snapshot?.market ?? initial?.market);

  const api = useCallback(async (data: Record<string, unknown>, signal?: AbortSignal): Promise<ApiReply> => {
    const accessToken = await getAccessToken();
    if (!mounted.current || signal?.aborted) throw new Error("stale-wallet");
    if (!accessToken) throw new Error("unauthenticated");
    const response = await fetch("/api/debro-direct/trade", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + accessToken },
      body: JSON.stringify({ wallet: address, ...data }),
      signal,
    });
    const result = await response.json() as ApiReply;
    if (!response.ok) {
      const error = new Error(result.error ?? "trade-unavailable") as Error & { detail?: ApiReply };
      error.detail = result;
      throw error;
    }
    if (result.result && result.result.review.wallet !== address ||
      result.preview && result.preview.wallet !== address) throw new Error("stale-wallet");
    return result;
  }, [address, getAccessToken]);

  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/debro-direct/snapshot?wallet=" + encodeURIComponent(address), {
      cache: "no-store", signal: controller.signal,
    }).then(async response => {
      if (!response.ok) throw new Error();
      const data = await response.json() as DirectSnapshotDTO;
      if (data.walletAddress !== address || controller.signal.aborted) return;
      setSnapshot(data);
      setSnapshotError(false);
    }).catch(() => {
      if (!controller.signal.aborted) setSnapshotError(true);
    });
    return () => controller.abort();
  }, [address, reload]);

  // Read-only refresh while the page is active; no wallet prompts, no writes.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") setReload(value => value + 1);
    }, 20_000);
    return () => window.clearInterval(timer);
  }, []);

  const loadHistory = useCallback(async () => {
    try {
      const reply = await api({ action: "history" });
      if (mounted.current) setHistory(reply.history ?? []);
    } catch { /* history is secondary; the trade flow stays usable */ }
  }, [api]);
  useEffect(() => {
    const timer = setTimeout(() => void loadHistory(), 0);
    return () => clearTimeout(timer);
  }, [loadHistory]);

  /** Continue a user's original intent after its prerequisite accounts finalize. */
  function scheduleContinue(result: TradeResult) {
    if (result.review.intent.operation !== "setup" || !result.followUp ||
      continuedSetup.current === result.id) return;
    continuedSetup.current = result.id;
    setTimeout(() => {
      if (!mounted.current) return;
      setProgressMessage(t("direct.success.accountReady"));
      const followUp = result.followUp!;
      void perform(async () => {
        const prepared = await requestPreparation(followUp);
        if (prepared) setPhase(null);
      });
    }, 0);
  }

  const status = trade?.status;
  const tradeId = trade?.id;
  useEffect(() => {
    if (busy || (mode !== "unknown" && status !== "pending") ||
      (status === "pending" && (!tradeId || pollAttempts.current >= 8))) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = async () => {
      try {
        const response = await api({ action: "status", id: tradeId }, controller.signal);
        if (controller.signal.aborted) return;
        setMode(response.active ? "active" : "disabled");
        const next = response.result;
        if (next) {
          setTrade(next);
          if (next.status === "finalized") {
            pollAttempts.current = 0;
            setPollExhausted(false);
            setPhase("success");
            setProgressMessage(successMessage(next));
            setReload(value => value + 1);
            void loadHistory();
            scheduleContinue(next);
          } else if (next.status === "failed") {
            setPhase("failure");
            setProgressMessage(t("direct.error.blockchain"));
          }
        }
        if (next?.status === "pending") {
          pollAttempts.current += 1;
          setPollExhausted(pollAttempts.current >= 8);
          if (pollAttempts.current < 8) timer = setTimeout(check, 6_000);
        }
      } catch {
        if (!controller.signal.aborted) {
          setProblem(t("direct.trade.unavailable"));
          if (status === "pending") {
            pollAttempts.current += 1;
            setPollExhausted(pollAttempts.current >= 8);
            if (pollAttempts.current < 8) timer = setTimeout(check, 7_000);
          }
        }
      }
    };
    void check();
    return () => { controller.abort(); clearTimeout(timer); };
  // scheduleContinue is a local helper over the same stable refs and api callback.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, busy, mode, status, tradeId, pollEpoch, loadHistory]);

  // A returning user resumes read-only tracking of an unresolved transaction.
  useEffect(() => {
    if (typeof document === "undefined") return;
    const resume = () => {
      if (document.visibilityState === "visible" && status === "pending" && pollAttempts.current >= 8) {
        pollAttempts.current = 0;
        setPollExhausted(false);
        setPollEpoch(value => value + 1);
      }
    };
    document.addEventListener("visibilitychange", resume);
    return () => document.removeEventListener("visibilitychange", resume);
  }, [status]);

  const visiblePhase: ProgressPhase | null = phase ?? (status === "pending" ? "confirming" : null);

  async function perform(action: () => Promise<void>) {
    if (running.current) return;
    running.current = true;
    setProblem(null);
    setBusy(true);
    try {
      await action();
    } catch (error) {
      if (mounted.current) {
        const detail = (error as Error & { detail?: ApiReply }).detail;
        if (detail?.error === "simulation-failed" && selected) {
          setSelected(null);
          setReload(value => value + 1);
          setProblem(t("direct.form.staleSelection"));
        } else if (detail?.error === "insufficient-sol") {
          const needed = detail.requiredSol ? formatAtomsDisplay(detail.requiredSol, 9) : null;
          setProblem(needed ? t("direct.insufficientSol") + " " + needed + " SOL" : t("direct.insufficientSol"));
        } else if (detail?.error === "review-unavailable" || detail?.error === "simulation-failed") {
          // An expired review can never be authorized. Drop it so a fresh one
          // can be prepared with the same form values, without a page reload.
          setTrade(null);
          setPreview(null);
          setProblem(t("direct.trade.reviewExpired"));
        } else {
          setProblem(errorText(error));
        }
        setPhase("failure");
      }
    } finally {
      running.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  /** Let the progress copy paint before the wallet opens its approval dialog. */
  function yieldToPaint() {
    return new Promise<void>(resolve => setTimeout(() => resolve(), 0));
  }

  async function requestPreparation(intent: DirectIntent) {
    setPhase("preparing");
    setProgressMessage(null);
    const response = await api({ action: "prepare", intent });
    if (!mounted.current) return null;
    setMode(response.active ? "active" : "disabled");
    setTrade(response.result);
    setPreview(response.preview ?? null);
    return response;
  }

  async function authorize(id: string): Promise<boolean> {
    setPhase("approval");
    await yieldToPaint();
    if (!mounted.current) return false;
    const permission = await api({ action: "authorize", id });
    if (!mounted.current) return false;
    if (!permission.active || !permission.unsigned ||
      permission.result?.status !== "signing" || permission.result.id !== id) throw new Error("review-unavailable");
    setTrade(permission.result);
    const signed = await sign(base64ToBytes(permission.unsigned), address);
    if (!mounted.current) return false;
    if (signed.status !== "verified" || !signed.signed) {
      const discarded = await api({ action: "discard", id });
      if (mounted.current) setTrade(discarded.result);
      setProblem(t(signed.status === "rejected" ? "direct.error.rejected"
        : signed.status === "unsupported-wallet" ? "direct.wallet.unsupported"
          : signed.code ? signErrorKeys[signed.code] : "direct.trade.walletError"));
      setPhase("failure");
      return false;
    }
    setPhase("submitting");
    const bytes = btoa(String.fromCharCode(...signed.signed));
    const submitted = await api({ action: "submit", id, signed: bytes });
    if (!mounted.current) return false;
    const next = submitted.result;
    setTrade(next);
    setUncertain(!next);
    if (next?.status === "finalized") {
      setPhase("success");
      setProgressMessage(successMessage(next));
      setReload(value => value + 1);
      void loadHistory();
      scheduleContinue(next);
    } else if (next?.status === "pending") {
      setPhase("confirming");
      pollAttempts.current = 0;
      setPollExhausted(false);
    }
    return true;
  }

  /** One user action drives preparation, optional account setup and the trade review. */
  function start(intent: DirectIntent) {
    void perform(async () => {
      const prepared = await requestPreparation(intent);
      if (!prepared) return;
      if (prepared.result?.review.intent.operation === "setup") {
        const setup = prepared.result;
        setPhase("account");
        setProgressMessage(t("direct.progress.twoApprovals"));
        await yieldToPaint();
        if (!mounted.current) return;
        const approved = await authorize(setup.id);
        if (!approved) return;
        // The exact pending setup is reconciled by the status effect below.
        return;
      }
      // A real, active trade is rendered from `trade`; `preview` is reserved for
      // the informational, non-authorizable review returned when trading is inactive.
      setPhase(null);
    });
  }

  function confirmOrder() {
    if (!confirmAvailable) return Promise.resolve();
    const id = trade!.id;
    return perform(async () => { await authorize(id); });
  }

  function cancelSelection() {
    setSelected(null);
    setPhase(null);
    setPreview(null);
    setProblem(null);
  }

  function discard() {
    if (!tradeId) { setPreview(null); setProblem(null); return; }
    void perform(async () => {
      try {
        const response = await api({ action: "discard", id: tradeId });
        if (!mounted.current) return;
        setTrade(response.result);
        setPreview(null);
        setPhase(null);
        setProblem(null);
      } catch {
        // The row may already be gone after expiry; clear local state anyway.
        if (!mounted.current) return;
        setTrade(null);
        setPreview(null);
        setPhase(null);
        setProblem(null);
      }
    });
  }

  function selectOrder(order: DirectOrderDTO) {
    const values = selectionValues(order, units);
    if (values.price !== null) setPriceInput(values.price);
    if (values.amount !== null) setAmountInput(values.amount);
    setSide(values.side);
    setSelected(order);
    setPreview(null);
    setProblem(null);
    if (amountInputRef.current) requestAnimationFrame(() => amountInputRef.current?.focus());
  }

  const review = preview ?? trade?.review ?? null;
  const confirmAvailable = canConfirmOrder({
    trade, wallet: address, active: mode === "active", devnet, busy, uncertain,
    informationalPreview: preview !== null,
  });
  const reviewVisible = Boolean(review) && (preview !== null ||
    status === "prepared" || status === "signing" || status === "pending");
  useEffect(() => {
    if (reviewVisible) reviewHeading.current?.focus();
  }, [reviewVisible]);

  const currentPriceAtoms = selected && units ? BigInt(selected.price)
    : units && priceInput ? pricePerStockToPerLotAtoms(priceInput, units) : null;
  const currentLots = units && amountInput ? stockAmountToLots(amountInput, units) : null;
  const tooLarge = Boolean(selected && currentLots !== null && currentLots > BigInt(selected.remainingLots));
  const invalidTick = Boolean(!selected && currentPriceAtoms !== null && units &&
    currentPriceAtoms % BigInt(units.priceTick) !== BigInt(0));
  const invalidPriceFormat = Boolean(!selected && priceInput.trim() !== "" && currentPriceAtoms === null);
  const invalidAmountFormat = Boolean(amountInput.trim() !== "" && currentLots === null);
  const total = displayedTotal(currentPriceAtoms, currentLots, units);
  const formError = problem && phase === "failure" ? problem : null;
  const phaseActive = visiblePhase !== null && visiblePhase !== "success" && visiblePhase !== "failure";
  const selectionDisabled = busy || uncertain || mode === "unknown" || reviewVisible || phaseActive;
  const actionDisabled = selectionDisabled ||
    tooLarge || invalidTick || !units || !currentPriceAtoms || !currentLots;

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (actionDisabled) return;
    if (selected) {
      start(fillIntent(selected, currentLots!));
    } else {
      const converted = createIntent(side, priceInput, amountInput, units);
      if ("error" in converted) {
        setProblem(t(converted.error === "invalid-amount" ? "direct.form.invalidAmountIncrement"
          : converted.error === "invalid-tick" ? "direct.form.invalidPriceIncrement"
            : "direct.form.invalidPriceFormat"));
        return;
      }
      start(converted.intent);
    }
  }

  function onCancelOrder(addressToCancel: string) {
    start({ operation: "cancel", order: addressToCancel });
  }

  async function copyAddress() {
    try {
      if (!navigator?.clipboard?.writeText) throw new Error("clipboard-unavailable");
      await navigator.clipboard.writeText(address);
      if (mounted.current) setCopyFeedback({ address, state: "copied" });
    } catch {
      if (mounted.current) setCopyFeedback({ address, state: "error" });
    }
  }

  const openOrders = (snapshot?.orders ?? []).filter(order => order.maker === address);
  const copyState = visibleCopyFeedback(copyFeedback, address);
  const tokens = snapshot?.tokens ?? [];
  const explorer = trade?.signature
    ? "https://explorer.solana.com/tx/" + trade.signature + "?cluster=devnet" : null;

  return <>
    <div className="direct-marketBar">
      <span>{t("direct.broker.subtitle")}</span>
      <span>{mode === "active" ? t("direct.trade.enabled") : mode === "disabled"
        ? t("direct.trade.disabled") : t("direct.trade.checking")}</span>
    </div>
    {!devnet && <p className="direct-status" data-level="error" role="alert">{t("direct.trade.unsupportedChain")}</p>}
    {snapshotError && <p className="direct-status" data-level="error" role="alert">{t("direct.error")}</p>}

    <div className="direct-tradingLayout">
      <DirectOrderBook orders={snapshot?.orders ?? initial?.orders ?? null} wallet={address}
        market={snapshot?.market ?? initial?.market} disabled={selectionDisabled} onSelect={selectOrder} />

      <section className="direct-card direct-formCard" aria-labelledby="direct-create-title">
        <h2 id="direct-create-title">{t("direct.section.placeOrder")}</h2>
        <div className="direct-sideToggle" role="group" aria-label={t("direct.table.side")}>
          {(["bid", "ask"] as const).map(option => <button key={option} type="button"
            className={`direct-sideButton ${side === option ? "direct-sideActive" : ""}`}
            aria-pressed={side === option}
            onClick={() => { setSide(option); if (selected) cancelSelection(); }}>
            {sideLabel(option)}
          </button>)}
        </div>
        <p className="direct-note">{t("direct.form.limitOrder")}</p>
        {selected && <div className="direct-selectedOrder" role="status">
          <span>{t(reviewLabelKey(userActionSide(selected.side, side)))} · {shortenAddress(selected.address, 6, 6)}</span>
          <button type="button" className="direct-linkButton" onClick={cancelSelection}>{t("direct.form.cancelSelection")}</button>
        </div>}
        <form className="direct-form" onSubmit={onSubmit}>
          <label>{t("direct.form.price")}
            <input required inputMode="decimal" value={priceInput} disabled={busy || phaseActive || reviewVisible}
              onChange={event => { setPriceInput(event.target.value); if (selected) cancelSelection(); }} />
          </label>
          <label>{t("direct.form.amount")}
            <input ref={amountInputRef} required inputMode="decimal" value={amountInput}
              disabled={busy || phaseActive || reviewVisible}
              onChange={event => setAmountInput(event.target.value)} />
          </label>
          <dl className="direct-formTotals">
            <dt>{t("direct.form.total")}</dt><dd className="direct-num">{total ?? "—"} dUSDC</dd>
            <dt>{t("direct.form.available")}</dt>
            <dd className="direct-num">{tokens.find(token => token.symbol === (side === "ask" ? "dSTOCK" : "dUSDC"))?.balanceDisplay ?? "—"}</dd>
          </dl>
          <p className="direct-note">{selected ? t("direct.form.fillNotice") : units ?
            `${t("direct.form.newOrderNotice")} ${t("direct.form.escrowNotice")} ${t("direct.form.tickPrefix")} ${tickDisplay(units, true)} ${t("direct.form.price")}.` : ""}</p>
          {invalidPriceFormat && <p className="direct-status" data-level="error" role="alert">{t("direct.form.invalidPriceFormat")}</p>}
          {invalidAmountFormat && <p className="direct-status" data-level="error" role="alert">{t("direct.form.invalidAmountIncrement")}</p>}
          {tooLarge && <p className="direct-status" data-level="error" role="alert">{t("direct.form.quantityTooLarge")}</p>}
          {invalidTick && <p className="direct-status" data-level="error" role="alert">{t("direct.form.invalidPriceIncrement")}</p>}
          {formError && <p className="direct-status" data-level="error" role="alert">{formError}</p>}
          <button className="direct-button" type="submit" disabled={actionDisabled}>
            {t(reviewLabelKey(userActionSide(selected?.side ?? null, side)))}
          </button>
        </form>
      </section>
    </div>

    {visiblePhase && <TransactionProgress phase={visiblePhase} context={
      trade?.review.intent.operation === "setup" || review?.intent.operation === "setup" ? "account"
        : trade?.review.intent.operation === "cancel" ? "cancel" : "order"
    } message={progressMessage} error={visiblePhase === "failure" ? problem : null}
      signature={explorer ? trade?.signature : null}
      longWait={visiblePhase === "confirming" && pollExhausted}
      onDismiss={visiblePhase === "failure" || visiblePhase === "success" ? () => { setPhase(null); setProblem(null); } : undefined} />}

    {reviewVisible && review && <section className="direct-card" aria-labelledby="direct-review-title">
      <h2 id="direct-review-title" ref={reviewHeading} tabIndex={-1}>{operationLabel(review.intent)}</h2>
      <ReviewDetails review={review} units={units} />
      {confirmAvailable && review.intent.operation !== "setup" &&
        <button className="direct-button" type="button" onClick={confirmOrder}>
          {t("direct.trade.confirmOrder")}</button>}
      {(preview || status === "prepared" || status === "signing") &&
        <button className="direct-button direct-buttonSecondary" type="button" disabled={busy || uncertain}
          onClick={discard}>{t("direct.trade.discard")}</button>}
    </section>}

    <div className="direct-bottomGrid">
      <section className="direct-card" aria-labelledby="direct-open-title">
        <div className="direct-tabs" role="tablist" aria-label={t("direct.section.orders")}>
          {(["open", "history", "balances"] as const).map(option => <button key={option} type="button"
            role="tab" aria-selected={tab === option} className={tab === option ? "direct-tabActive" : undefined}
            onClick={() => setTab(option)}>{t(option === "open" ? "direct.section.openOrders"
              : option === "history" ? "direct.section.history" : "direct.section.balances")}</button>)}
        </div>
        {tab === "open" && (openOrders.length === 0 ? <p className="direct-note">{t("direct.orders.emptyTitle")}</p>
          : <ul className="direct-list">{openOrders.map(order => <li key={order.address}>
            <span>{sideLabel(order.side)} · {units ? pricePerLotAtomsToPerStock(order.price, units) ?? order.priceDisplay : order.priceDisplay} {t("direct.form.priceUnitShort")} · {order.remainingBase} dSTOCK</span>
            <button type="button" className="direct-button direct-buttonSecondary"
              disabled={actionDisabled} onClick={() => onCancelOrder(order.address)}>{t("direct.trade.cancel")}</button>
          </li>)}</ul>)}
        {tab === "history" && (history.length === 0 ? <p className="direct-note">{t("direct.history.empty")}</p>
          : <ul className="direct-list">{history.map(entry => <li key={entry.id}>
            <span>{t(`direct.history.${entry.outcome}`)} · {entry.side ? sideLabel(entry.side) : entry.operation}</span>
            <span className="direct-meta">{new Date(entry.createdAt).toLocaleString()}</span>
          </li>)}</ul>)}
        {tab === "balances" && <dl className="direct-fields">
          <dt>SOL</dt><dd>{snapshot?.lamports ? formatAtomsDisplay(snapshot.lamports, 9) : "—"}</dd>
          {tokens.map(token => <div className="direct-balanceRow" key={token.mint}>
            <dt>{token.symbol}</dt><dd>{token.exists ? token.balanceDisplay : t("direct.balances.missing")}</dd>
          </div>)}
        </dl>}
        <div className="direct-actions">
          <button className="direct-button direct-buttonSecondary" type="button"
            onClick={() => void copyAddress()} aria-label={t("direct.copyAddress")}>
            {copyState === "copied" ? t("direct.copied")
              : copyState === "error" ? t("direct.copyFailed") : t("direct.copyAddress")}
          </button>
        </div>
      </section>
    </div>
  </>;
}

function ReviewDetails({ review, units }: { review: TradeReview; units: MarketUnits | null }) {
  const { intent } = review;
  const tradeIntent = intent.operation === "create" || intent.operation === "fill" ? intent : null;
  const operationTokens = tradeIntent && review.baseAtoms !== null && review.quoteAtoms !== null && units;
  const asking = reviewPaysBase(intent);
  const price = tradeIntent && units ? pricePerLotAtomsToPerStock(tradeIntent.price, units) : null;
  const amount = units ? baseAtomsToStock(review.baseAtoms ?? "0", units) : null;
  const total = tradeIntent && units ? totalFromAtoms(BigInt(tradeIntent.price), BigInt(tradeIntent.lots), units) : null;
  return <>
    {intent.operation === "setup" && <p className="direct-note">{t("direct.progress.twoApprovals")}</p>}
    {intent.operation === "create" && <p className="direct-note">{t("direct.form.escrowNotice")}</p>}
    <dl className="direct-fields direct-reviewFields">
      {operationTokens && <>
        <dt>{t("direct.table.price")}</dt>
        <dd>{price ?? formatAtomsDisplay(tradeIntent?.price ?? "0")} dUSDC per dSTOCK</dd>
        <dt>{t("direct.form.amount")}</dt><dd>{amount ?? "—"} dSTOCK</dd>
        <dt>{t("direct.form.total")}</dt><dd>{total ?? "—"} dUSDC</dd>
        <dt>{intent.operation === "create" ? t("direct.trade.escrow") : t("direct.trade.pay")}</dt>
        <dd>{asking ? `${amount} dSTOCK` : `${total} dUSDC`}</dd>
        <dt>{intent.operation === "create" ? t("direct.trade.receiveIfFilled") : t("direct.trade.receive")}</dt>
        <dd>{asking ? `${total} dUSDC` : `${amount} dSTOCK`}</dd>
      </>}
      {review.refundAtoms && <><dt>{t("direct.trade.refundEstimate")}</dt>
        <dd>{formatAtomsDisplay(review.refundAtoms)} {review.refundMint === DIRECT_DSTOCK_MINT ? "dSTOCK" : "dUSDC"}</dd></>}
    </dl>
    {intent.operation === "create" && <p className="direct-note">{t("direct.form.newOrderNotice")}</p>}
    {intent.operation === "fill" && <p className="direct-note">{t("direct.trade.fillRace")}</p>}
  </>;
}
