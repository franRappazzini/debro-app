"use client";

import Link from "next/link";
import { usePrivy } from "@privy-io/react-auth";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { getI18n } from "@/lib/i18n/index.mts";
import { DIRECT_DSTOCK_MINT, isDevnetChain } from "@/lib/debro-direct/config.mts";
import {
  MAX_TRADE_ATOMS, type DirectIntent, type Side, type TradeResult, type TradeReview,
} from "@/lib/debro-direct/trading-intent.mts";
import type { TradeHistoryEntry } from "@/lib/debro-direct/trading-ledger.mts";
import type { DirectMarketDTO, DirectOrderDTO, DirectSnapshotDTO } from "@/lib/debro-direct/types.mts";
import { formatAtomsDisplay, shortenAddress } from "@/lib/debro-direct/view.mts";
import {
  atomsToDecimal, baseAtomsToStock, pricePerLotAtomsToPerStock, pricePerStockToPerLotAtoms,
  stockAmountToLots, tickDisplay, totalFromAtoms, type MarketUnits,
} from "@/lib/debro-direct/trading-units.mts";
import {
  canConfirmOrder, createIntent, displayedTotal, fillIntent, intentActionSide, maximumOrderLots, reviewLabelKey,
  reviewPaysBase, selectionValues, sortBook, userActionSide,
} from "@/lib/debro-direct/broker-order.mts";
import type { SignErrorCode, WalletCandidate } from "@/lib/debro-direct/wallet/contract.mts";
import type { DirectWalletState } from "@/lib/debro-direct/wallet/privy-adapter";
import { base64ToBytes } from "@/lib/debro-direct/wire.mts";
import { announceDemoAssetsChanged } from "@/lib/data/demo-assets.mts";
import TransactionProgress, { type ProgressPhase } from "./transaction-progress";
import DemoMarketLayout from "./demo-market-layout";
import DemoOnboarding from "./demo-onboarding";
import TradeReviewDialog from "./trade-review-dialog";
import TradingActivity from "./trading-activity";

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
type PreparationRequest = { intent: DirectIntent } | { id: string };
const { t } = getI18n();
const statusPollLimit = 18;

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
  "simulation-instruction-error": "direct.trade.simulationFailed",
  "compute-budget-exceeded": "direct.trade.simulationFailed",
  "simulation-effects-mismatch": "direct.trade.effectsMismatch",
  "blockhash-unavailable": "direct.trade.rpcState",
  "blockhash-expired": "direct.trade.reviewExpired",
  "stale-rpc-state": "direct.trade.rpcState",
  "missing-maker-state": "direct.trade.setupAccountsUnavailable",
  "missing-token-account": "direct.trade.setupAccountsUnavailable",
  "setup-verification-pending": "direct.trade.setupAccountsUnavailable",
  "rpc-timeout": "direct.trade.rpcUnavailable",
  "rpc-rate-limited": "direct.trade.rpcUnavailable",
  "rpc-transport": "direct.trade.rpcUnavailable",
  "ORDER_NOT_CANCELLABLE": "direct.form.staleSelection",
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
  if (intent.operation === "setup") return t("direct.trade.reviewSetup");
  if (intent.operation === "cancel") return t("demo.reviewCancellation");
  const actionSide = intentActionSide(intent);
  return t(actionSide ? reviewLabelKey(actionSide) : "direct.form.reviewBuy");
}

function successMessage(result: TradeResult): string {
  const operation = result.review.intent.operation;
  if (operation === "create") return t("demo.toastPlaced");
  if (operation === "fill") return t("demo.toastFilled");
  if (operation === "cancel") return t("demo.toastCanceled");
  return t("direct.success.accountReady");
}

/** A broker-style order book: separate asks/bids, price amounts and totals. */
export function DirectOrderBook({ orders, wallet, market, loading, disabled, selected, onSelect }: {
  orders: readonly DirectOrderDTO[] | null;
  wallet?: string;
  market?: DirectMarketDTO;
  loading?: boolean;
  disabled?: boolean;
  selected?: string;
  onSelect?: (order: DirectOrderDTO) => void;
}) {
  const units = unitsOf(market);
  const { asks, bids, spread } = sortBook(orders ?? [], units);
  const maxLots = (orders ?? []).reduce((largest, order) => {
    const lots = BigInt(order.remainingLots);
    return lots > largest ? lots : largest;
  }, BigInt(0));

  function rows(entries: readonly DirectOrderDTO[]) {
    return entries.map(order => {
      const price = units ? pricePerLotAtomsToPerStock(order.price, units) : null;
      const ownOrder = wallet === order.maker;
      const selectable = !disabled && Boolean(onSelect) && !ownOrder && price !== null;
      const depth = maxLots ? Number(BigInt(order.remainingLots) * BigInt(10_000) / maxLots) / 100 : 0;
      const isSelected = selected === order.address;
      return <tr key={order.address} className={`direct-depthRow direct-depth-${order.side}`}
        data-selected={isSelected || undefined}
        style={{ backgroundSize: `${depth}% 100%` }}>
        <td className={order.side === "ask" ? "direct-sell" : "direct-buy"}>
          {ownOrder && <span className="direct-ownBadge" aria-hidden="true">{t("direct.trade.yourOrder")}</span>}
          <button type="button" className="direct-rowButton" disabled={!selectable} aria-pressed={isSelected}
            aria-label={`${ownOrder ? t("direct.trade.yourOrder") + " · " + sideLabel(order.side) : sideLabel(order.side === "ask" ? "bid" : "ask")} · ${price ?? "—"} dUSDC · ${order.remainingBase} dSTOCK`}
            onClick={() => { if (selectable) onSelect?.(order); }}>
            {price ?? "—"}
          </button>
        </td>
        <td>{order.remainingBase}</td>
        <td>{units ? totalFromAtoms(BigInt(order.price), BigInt(order.remainingLots), units) : order.remainingQuote}</td>
      </tr>;
    });
  }

  return <section className="direct-card direct-bookCard" aria-labelledby="direct-orders-title">
    <div className="direct-bookTitle"><h2 id="direct-orders-title">{t("demo.orderBook")}</h2><span className="broker-secondary">dSTOCK / dUSDC</span></div>
    {orders === null ? <p className="direct-note" role="status">{t(loading ? "direct.loading" : "direct.error")}</p> :
      !orders.length ? <p className="direct-bookEmpty">{t("demo.emptyBook")}</p> :
      <div className="direct-bookScroll" role="region" tabIndex={0} aria-labelledby="direct-orders-title">
        <table className="direct-bookTable">
          <thead><tr>
            <th scope="col">{t("demo.bookPrice")}</th>
            <th scope="col">{t("direct.table.amount")}</th>
            <th scope="col">{t("direct.table.total")}</th>
          </tr></thead>
          <tbody aria-label={t("direct.section.asks")}>
            <tr className="direct-bookLabel"><th colSpan={3} scope="rowgroup">{t("direct.section.asks")}</th></tr>
            {asks.length ? rows([...asks].reverse()) : <tr><td colSpan={3} className="direct-bookEmpty">{t("direct.form.emptyAsks")}</td></tr>}
          </tbody>
          <tbody><tr><td colSpan={3} className="direct-spread">{t("direct.table.spread")} <strong>{spread === null ? "—" : `${spread} dUSDC`}</strong></td></tr></tbody>
          <tbody aria-label={t("direct.section.bids")}>
            <tr className="direct-bookLabel"><th colSpan={3} scope="rowgroup">{t("direct.section.bids")}</th></tr>
            {bids.length ? rows(bids) : <tr><td colSpan={3} className="direct-bookEmpty">{t("direct.form.emptyBids")}</td></tr>}
          </tbody>
        </table>
      </div>}
  </section>;
}

export function DirectTradingPanel({ wallet, sign, initial, walletStatus }: {
  wallet: WalletCandidate;
  sign: DirectWalletState["sign"];
  walletStatus: (locked: boolean) => ReactNode;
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
  const [reviewHidden, setReviewHidden] = useState(false);
  const [setupStep, setSetupStep] = useState<1 | 2 | null>(null);
  const [retryPreparation, setRetryPreparation] = useState<PreparationRequest | null>(null);
  const [staleSelection, setStaleSelection] = useState(false);
  const [pendingToastHidden, setPendingToastHidden] = useState(false);
  const [phase, setPhase] = useState<ProgressPhase | null>(null);
  const [progressMessage, setProgressMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const pollAttempts = useRef(0);
  const statusRequest = useRef<Promise<ApiReply> | null>(null);
  const [pollEpoch, setPollEpoch] = useState(0);
  const [pollExhausted, setPollExhausted] = useState(false);
  const [side, setSide] = useState<Side>("bid");
  const [priceInput, setPriceInput] = useState("");
  const [amountInput, setAmountInput] = useState("");
  const [selected, setSelected] = useState<DirectOrderDTO | null>(null);
  const [history, setHistory] = useState<readonly TradeHistoryEntry[] | null>(null);
  const [historyError, setHistoryError] = useState(false);
  const historyRequest = useRef(0);
  const running = useRef(false);
  const continuedSetup = useRef<string | null>(null);
  const continuationTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const mounted = useRef(false);
  const ticketHeading = useRef<HTMLHeadingElement>(null);
  const amountInputRef = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      clearTimeout(continuationTimer.current);
    };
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
    const request = ++historyRequest.current;
    try {
      const reply = await api({ action: "history" });
      if (!mounted.current || request !== historyRequest.current) return;
      setHistory(reply.history ?? []);
      setHistoryError(false);
    } catch {
      if (mounted.current && request === historyRequest.current) setHistoryError(true);
    }
  }, [api]);
  useEffect(() => {
    const timer = setTimeout(() => void loadHistory(), 0);
    return () => clearTimeout(timer);
  }, [loadHistory]);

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
        if (selected && detail?.error && errorKeys[detail.error as keyof typeof errorKeys] === "direct.form.staleSelection") {
          setStaleSelection(true);
          setReload(value => value + 1);
          setProblem(t("direct.form.staleSelection"));
        } else if (detail?.error === "insufficient-sol") {
          const needed = detail.requiredSol ? formatAtomsDisplay(detail.requiredSol, 9) : null;
          setProblem(needed ? t("direct.insufficientSol") + " " + needed + " SOL" : t("direct.insufficientSol"));
        } else if (detail?.error === "review-unavailable" || (error instanceof Error && error.message === "review-unavailable")) {
          // An expired review can never be authorized. Drop it so a fresh one
          // can be prepared with the same form values, without a page reload.
          setTrade(null);
          setPreview(null);
          setSetupStep(null);
          setProblem(t("direct.trade.reviewExpired"));
        } else if (detail?.error === "trade-in-progress" || !detail && !(error instanceof Error && error.message === "stale-wallet")) {
          setMode("unknown"); // A reservation or signing grant may already be in the journal.
          setProblem(errorText(error));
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

  async function requestPreparation(request: PreparationRequest) {
    // Keep the owned request so a lost response or a reservation conflict can
    // be retried without a refresh and without falling back to an older id.
    setRetryPreparation(request);
    setPhase("preparing");
    setProgressMessage(null);
    setReviewHidden(false);
    setPendingToastHidden(false);
    const response = await api({ action: "prepare", ...request });
    if (!mounted.current) return null;
    setMode(response.active ? "active" : "disabled");
    setTrade(response.result);
    setPreview(response.preview ?? null);
    return response;
  }

  function retryReview(request: PreparationRequest) {
    if (running.current || !mounted.current) return;
    if ("id" in request && trade?.review.atomicFallback) setSetupStep(2);
    void perform(async () => {
      setRetryPreparation(request);
      const response = await requestPreparation(request);
      if (!response) return;
      // A retry only recreates a review. Even a Setup review now requires an
      // explicit confirmation before opening the wallet.
      setRetryPreparation(null);
      setPhase(null);
    });
  }

  /** Continue only a verified legacy fallback after its setup finalizes. */
  function scheduleContinue(result: TradeResult) {
    if (!result.review.atomicFallback || result.review.intent.operation !== "setup" ||
      !result.followUp || continuedSetup.current === result.id) return;
    continuedSetup.current = result.id;
    setSetupStep(2);
    continuationTimer.current = setTimeout(() => {
      if (!mounted.current) return;
      retryReview({ id: result.id });
    }, 0);
  }

  const status = trade?.status;
  const tradeId = trade?.id;
  useEffect(() => {
    const tracking = status === "pending" || uncertain;
    if (busy || (mode !== "unknown" && !tracking) ||
      (tracking && (!tradeId || pollAttempts.current >= statusPollLimit))) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let failures = 0;
    let trackedId = tracking ? tradeId : undefined;
    function again(failed: boolean, verifying: boolean) {
      pollAttempts.current += 1;
      setPollExhausted(pollAttempts.current >= statusPollLimit);
      if (pollAttempts.current >= statusPollLimit) return;
      failures = failed ? failures + 1 : 0;
      const delay = failed ? Math.min(8_000, 1_500 * 2 ** (failures - 1)) :
        verifying ? Math.min(2_500, 500 + (pollAttempts.current - 1) * 250) :
          Math.min(2_500, 750 + (pollAttempts.current - 1) * 250);
      timer = setTimeout(check, delay);
    }
    const check = async () => {
      try {
        // Effects may restart when the wallet or pending state changes. Wait
        // for any superseded fetch to finish before starting another read.
        while (statusRequest.current) {
          await statusRequest.current.catch(() => {});
          if (controller.signal.aborted) return;
        }
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]);
        const request = api({ action: "status", id: trackedId }, signal);
        statusRequest.current = request;
        const response = await request.finally(() => { statusRequest.current = null; });
        if (controller.signal.aborted || running.current) return;
        if (signal.aborted) throw signal.reason;
        setMode(response.active ? "active" : "disabled");
        const next = response.result;
        if (uncertain && next && next.status !== "signing" && next.status !== "prepared") setUncertain(false);
        if (!next && !trackedId) setTrade(null);
        if (next) {
          setTrade(previous => {
            if (previous?.id !== next.id || previous.status !== "pending" || next.status !== "pending") return next;
            if (next.chainStatus === "verifying" ||
              next.chainStatus === "confirmed" && previous.chainStatus !== "verifying" ||
              previous.chainStatus !== "confirmed" && previous.chainStatus !== "verifying") {
              return previous.chainStatus === next.chainStatus ? previous : next;
            }
            return previous;
          });
          if (next.setupId) setSetupStep(2);
          if (next.status === "finalized") {
            pollAttempts.current = 0;
            setPollExhausted(false);
            if (trackedId) {
              setPhase("success");
              setProgressMessage(successMessage(next));
            }
            setReload(value => value + 1);
            void loadHistory();
            scheduleContinue(next);
          } else if (next.status === "failed" && trackedId) {
            setPhase("failure");
            setProgressMessage(next.signature ? t("direct.error.blockchain") : t("direct.trade.reviewExpired"));
          } else if (next.status === "failed" && next.setupId && !next.signature) {
            setRetryPreparation({ id: next.setupId });
          }
        }
        if (next?.status === "pending") trackedId = next.id;
        if (next?.status === "pending" || (uncertain && (!next || next.status === "signing" || next.status === "prepared"))) {
          again(next?.chainStatus === "unavailable", next?.chainStatus === "verifying");
        }
      } catch {
        if (!controller.signal.aborted) {
          if (trackedId) again(true, false);
          else setProblem(t("direct.trade.unavailable"));
        }
      }
    };
    void check();
    return () => { controller.abort(); clearTimeout(timer); };
  // scheduleContinue is a local helper over the same stable refs and api callback.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, busy, mode, status, tradeId, pollEpoch, loadHistory, uncertain]);

  // A returning user resumes read-only tracking of an unresolved transaction.
  useEffect(() => {
    if (typeof document === "undefined") return;
    const resume = () => {
      if (document.visibilityState === "visible" && (status === "pending" || uncertain) &&
        pollAttempts.current >= statusPollLimit) {
        pollAttempts.current = 0;
        setPollExhausted(false);
        setPollEpoch(value => value + 1);
      }
    };
    document.addEventListener("visibilitychange", resume);
    return () => document.removeEventListener("visibilitychange", resume);
  }, [status, uncertain]);

  useEffect(() => {
    if (phase !== "submitted") return;
    const timeout = setTimeout(() => setPhase("confirming"), 1600);
    return () => clearTimeout(timeout);
  }, [phase]);

  useEffect(() => {
    if (phase !== "success") return;
    const timeout = setTimeout(() => { setPhase(null); setProgressMessage(null); }, 5000);
    return () => clearTimeout(timeout);
  }, [phase, tradeId]);

  const pending = status === "pending" || uncertain;
  const pendingCopy = trade?.chainStatus === "verifying" ? "direct.trade.verifying" :
    trade?.chainStatus === "confirmed" ? "direct.trade.confirmed" :
      trade?.chainStatus === "unavailable" ? "direct.trade.statusUnavailable" : null;
  const visiblePhase: ProgressPhase | null = pending
    ? pendingToastHidden ? null : phase === "submitted" ? phase : "confirming"
    : phase;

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
      if (!mounted.current) return false;
      setTrade(discarded.result);
      setProblem(t(signed.status === "rejected" ? "direct.error.rejected"
        : signed.status === "unsupported-wallet" ? "direct.wallet.unsupported"
          : signed.code ? signErrorKeys[signed.code] : "direct.trade.walletError"));
      setPhase("failure");
      return false;
    }
    setPhase("submitting");
    const bytes = btoa(String.fromCharCode(...signed.signed));
    let submitted: ApiReply;
    try {
      submitted = await api({ action: "submit", id, signed: bytes });
    } catch (error) {
      if (mounted.current) {
        const code = (error as Error & { detail?: ApiReply }).detail?.error;
        if (!code || code === "trade-unavailable") {
          pollAttempts.current = 0;
          setPollExhausted(false);
          setUncertain(true);
        } else {
          setMode("unknown");
        }
      }
      throw error;
    }
    if (!mounted.current) return false;
    const next = submitted.result;
    if (next) setTrade(next);
    setUncertain(!next);
    if (!next || next.status === "pending") {
      pollAttempts.current = 0;
      setPollExhausted(false);
    }
    if (next?.status === "finalized") {
      setPhase("success");
      setProgressMessage(successMessage(next));
      setReload(value => value + 1);
      void loadHistory();
      // Wallet available balances changed: Home/Portfolio refresh their own
      // wallet-scoped demo-asset section without polling this screen.
      announceDemoAssetsChanged(address);
      scheduleContinue(next);
    } else if (next?.status === "pending") {
      setPhase("submitted");
    } else if (!next) {
      setPhase("confirming");
    } else {
      setProblem(next.status === "failed" ? t("direct.error.blockchain") : t("direct.trade.interrupted"));
      setPhase("failure");
    }
    return next?.status === "pending" || next?.status === "finalized";
  }

  /** One user action prepares one atomic review; one approval signs one transaction. */
  function start(intent: DirectIntent) {
    if (running.current || pending || !mounted.current) return;
    setSetupStep(null);
    void perform(async () => {
      const prepared = await requestPreparation({ intent });
      if (!prepared) return;
      // Only a verified oversized combination can return a legacy setup review.
      // It still requires explicit confirmation; no setup is auto-signed.
      const fallback = prepared.result?.review.atomicFallback !== undefined;
      setSetupStep(fallback ? 1 : null);
      setRetryPreparation(fallback ? { intent } : null);
      setPhase(fallback ? "account" : null);
      setProgressMessage(null);
    });
  }

  function confirmOrder() {
    if (!confirmAvailable || !trade || running.current) return Promise.resolve();
    const { id, setupId, review, followUp } = trade;
    return perform(async () => {
      setRetryPreparation(setupId ? { id: setupId } : { intent: followUp ?? review.intent });
      if (await authorize(id)) setRetryPreparation(null);
    });
  }

  function cancelSelection() {
    setSelected(null);
    setStaleSelection(false);
    setPriceInput("");
    setAmountInput("");
    setProblem(null);
  }

  function discard() {
    if (running.current || pending) return;
    setReviewHidden(true);
    setSetupStep(null);
    setRetryPreparation(null);
    if (preview || !tradeId) { setPreview(null); setProblem(null); return; }
    if (pending || (status !== "prepared" && status !== "signing")) return;
    void perform(async () => {
      const response = await api({ action: "discard", id: tradeId });
      if (!mounted.current) return;
      setTrade(response.result);
      setPreview(null);
      setPhase(null);
    });
  }

  function selectOrder(order: DirectOrderDTO) {
    if (!units || order.maker === address) return;
    const values = selectionValues(order, units);
    if (values.price === null) return;
    const payToken = values.side === "ask" ? "dSTOCK" : "dUSDC";
    const available = tokens.find(token => token.symbol === payToken)?.balance ?? null;
    const costPerLot = values.side === "ask" ? BigInt(units.baseLotSize) : BigInt(order.price);
    const orderLots = BigInt(order.remainingLots);
    const maxTradeLots = maximumOrderLots(BigInt(order.price), units);
    const maxWalletLots = available === null ? orderLots : BigInt(available) / costPerLot;
    const lots = [orderLots, maxTradeLots, maxWalletLots].reduce((a, b) => a < b ? a : b);
    setPriceInput(values.price);
    setAmountInput(lots > BigInt(0) ? baseAtomsToStock(lots * BigInt(units.baseLotSize), units) : "");
    setSide(values.side);
    setSelected(order);
    setStaleSelection(false);
    setPreview(null);
    setProblem(null);
    requestAnimationFrame(() => {
      amountInputRef.current?.focus({ preventScroll: true });
      amountInputRef.current?.scrollIntoView({ block: "center" });
    });
  }

  const review = preview ?? trade?.review ?? null;
  const reviewIntent = review?.intent;
  const confirmAvailable = canConfirmOrder({
    trade, wallet: address, active: mode === "active", devnet, busy, uncertain,
    informationalPreview: preview !== null,
  });
  const reviewVisible = Boolean(review && !reviewHidden &&
    !busy && !pending && (preview || status === "prepared"));
  const interrupted = !pending && !busy && !reviewVisible && (status === "prepared" || status === "signing");

  const currentPriceAtoms = selected && units ? BigInt(selected.price)
    : units && priceInput ? pricePerStockToPerLotAtoms(priceInput, units) : null;
  const currentLots = units && amountInput ? stockAmountToLots(amountInput, units) : null;
  const tooLarge = Boolean(selected && currentLots !== null && currentLots > BigInt(selected.remainingLots));
  const invalidTick = Boolean(!selected && currentPriceAtoms !== null && units &&
    currentPriceAtoms % BigInt(units.priceTick) !== BigInt(0));
  const invalidPriceFormat = Boolean(!selected && priceInput.trim() !== "" && currentPriceAtoms === null);
  const invalidAmountFormat = Boolean(amountInput.trim() !== "" && currentLots === null);
  const total = displayedTotal(currentPriceAtoms, currentLots, units);
  const payToken = side === "ask" ? "dSTOCK" : "dUSDC";
  const tokens = snapshot?.tokens ?? [];
  const availableToken = tokens.find(token => token.symbol === payToken);
  const availableAtoms = availableToken?.balance == null ? null : BigInt(availableToken.balance);
  const costPerLot = units && side === "ask" ? BigInt(units.baseLotSize) : currentPriceAtoms;
  const amountLimit = Boolean(currentPriceAtoms && currentLots && units &&
    (currentPriceAtoms > MAX_TRADE_ATOMS || currentLots > maximumOrderLots(currentPriceAtoms, units)));
  const insufficientBalance = availableAtoms !== null && costPerLot !== null &&
    (currentLots !== null ? costPerLot * currentLots > availableAtoms : Boolean(selected && costPerLot > availableAtoms));
  const continuingSetup = setupStep === 2 && status === "finalized" && Boolean(trade?.review.atomicFallback) &&
    trade?.review.intent.operation === "setup" && phase !== "failure";
  const selectionDisabled = busy || pending || continuingSetup || mode === "unknown" || reviewVisible || interrupted || !devnet;
  const actionDisabled = selectionDisabled || staleSelection ||
    tooLarge || invalidTick || amountLimit || insufficientBalance || !units || !currentPriceAtoms || !currentLots;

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

  const openOrders = (snapshot?.orders ?? []).filter(order => order.maker === address);
  const marketSnapshot = snapshot ?? initial;
  const balanceList = <dl className="direct-fields">
    <dt>SOL</dt><dd>{snapshot?.lamports ? formatAtomsDisplay(snapshot.lamports, 9) : "—"}</dd>
    {(["dSTOCK", "dUSDC"] as const).map(symbol => <div className="direct-balanceRow" key={symbol}>
      <dt>{symbol}</dt><dd>{tokens.find(token => token.symbol === symbol)?.balanceDisplay ?? "—"}</dd>
    </div>)}
  </dl>;

  return <>
    <DemoMarketLayout snapshot={marketSnapshot}
      onboarding={<DemoOnboarding walletAddress={address} snapshot={snapshot} history={history} latestTrade={trade} />}
      book={<DirectOrderBook orders={marketSnapshot?.orders ?? null} wallet={address}
        market={marketSnapshot?.market} disabled={selectionDisabled} selected={selected?.address} onSelect={selectOrder} />}
      ticket={<>
        {walletStatus(busy || reviewVisible)}
        <section className="direct-card direct-formCard" aria-labelledby="direct-create-title">
          <h2 id="direct-create-title" ref={ticketHeading} tabIndex={-1}>{t("direct.section.placeOrder")}</h2>
          <div className="direct-sideToggle" role="group" aria-label={t("direct.table.side")}>
            {(["bid", "ask"] as const).map(option => <button key={option} type="button" data-side={option}
              className="direct-sideButton" aria-pressed={side === option} disabled={selectionDisabled || Boolean(selected)}
              onClick={() => setSide(option)}>{sideLabel(option)}</button>)}
          </div>
          <p className="direct-orderType">{t("demo.orderType")} <strong>{t(selected ? "demo.fill" : "demo.limit")}</strong></p>
          {selected && <div className="direct-selectedOrder">
            <span>{t(side === "bid" ? "direct.trade.fillAsk" : "direct.trade.fillBid")}</span>
            <button type="button" className="direct-linkButton" disabled={selectionDisabled} onClick={cancelSelection}>{t("direct.form.cancelSelection")}</button>
          </div>}
          <form className="direct-form" onSubmit={onSubmit}>
            <label>{t(selected ? "demo.bookPrice" : "demo.limitPrice")}
              <input required inputMode="decimal" value={priceInput} readOnly={Boolean(selected)} disabled={selectionDisabled}
                aria-invalid={invalidPriceFormat || invalidTick} aria-describedby={invalidPriceFormat || invalidTick ? "direct-price-error" : undefined}
                onChange={event => setPriceInput(event.target.value)} />
            </label>
            {invalidPriceFormat && <p id="direct-price-error" className="direct-validation" role="alert">{t("direct.form.invalidPriceFormat")}</p>}
            {invalidTick && units && <p id="direct-price-error" className="direct-validation" role="alert">{t("direct.form.invalidPriceIncrement")} {tickDisplay(units, true)} dUSDC.</p>}
            <label>{t("direct.form.amount")}
              <input ref={amountInputRef} required inputMode="decimal" value={amountInput} disabled={selectionDisabled}
                aria-invalid={invalidAmountFormat || tooLarge || amountLimit || insufficientBalance}
                aria-describedby={invalidAmountFormat || tooLarge || amountLimit || insufficientBalance ? "direct-amount-error" : undefined}
                onChange={event => setAmountInput(event.target.value)} />
            </label>
            {(invalidAmountFormat || tooLarge || amountLimit || insufficientBalance) && <p id="direct-amount-error" className="direct-validation" role="alert">
              {t(invalidAmountFormat ? "direct.form.invalidAmountIncrement" : tooLarge ? "direct.form.quantityTooLarge"
                : amountLimit ? "direct.trade.amountLimit" : "direct.trade.insufficientTokens")}
            </p>}
            {staleSelection && <p className="direct-validation" role="alert">{t("direct.form.staleSelection")}</p>}
            <dl className="direct-formTotals">
              <dt>{t("direct.form.total")}</dt><dd>{total ?? "—"} dUSDC</dd>
              <dt>{t("demo.available")}</dt><dd>{availableToken?.balanceDisplay ?? "—"} {payToken}</dd>
            </dl>
            {selected && <p className="direct-note">{t("direct.form.fillNotice")}</p>}
            {!devnet && <p className="direct-validation" role="alert">{t("direct.trade.unsupportedChain")}</p>}
            {mode === "disabled" && <p className="direct-note">{t("direct.trade.disabled")}</p>}
            {mode === "unknown" && <div>
              <p className="direct-note" role="status">{problem ?? t("direct.trade.checking")}</p>
              {problem && <button className="direct-linkButton" type="button" onClick={() => {
                setProblem(null);
                setPollEpoch(value => value + 1);
              }}>{t("direct.progress.retry")}</button>}
            </div>}
            <button className="direct-button direct-reviewButton" type="submit" disabled={actionDisabled}>
              {t(reviewLabelKey(userActionSide(selected?.side ?? null, side)))}
            </button>
          </form>
          <Link className="direct-fundsLink" href="/demo-tokens">{t("demo.getFunds")}</Link>
        </section>
        <section className="direct-card direct-walletBalances"><h2>{t("demo.available")}</h2>{balanceList}
          {snapshotError && <p className="direct-validation" role="status">{t("direct.error")}</p>}
        </section>
      </>} />

    {visiblePhase && !reviewVisible && <TransactionProgress toast phase={visiblePhase}
      context={trade?.review.intent.operation === "setup" ? "account" : "order"}
      step={((setupStep === 1 && busy) || (pending && trade?.review.intent.operation === "setup"))
        ? t("demo.setupStepOne") : setupStep === 2 && busy ? t("demo.setupStepTwo") : undefined}
      message={visiblePhase === "success" || visiblePhase === "failure" ? progressMessage :
        pendingCopy ? t(pendingCopy) : null}
      error={visiblePhase === "failure" ? problem : null}
      signature={pending || visiblePhase === "success" || visiblePhase === "failure" ? trade?.signature : null}
      longWait={visiblePhase === "confirming" && pollExhausted}
      onDismiss={pending ? () => setPendingToastHidden(true) :
        visiblePhase === "failure" || visiblePhase === "success" ? () => { setPhase(null); setProblem(null); } : undefined} />}

    {reviewVisible && review && reviewIntent && <TradeReviewDialog title={operationLabel(reviewIntent)}
      confirmation={t(reviewIntent.operation === "setup" ? "direct.trade.confirmSetup" :
        reviewIntent.operation === "cancel" ? "demo.confirmCancellation" : "direct.trade.confirmOrder")}
      onCancel={() => { discard(); ticketHeading.current?.focus({ preventScroll: true }); }}
      onConfirm={confirmAvailable ? () => { ticketHeading.current?.focus({ preventScroll: true }); return confirmOrder(); } : undefined}>
      {review.atomicFallback && <p className="direct-note" role="status">{t("direct.trade.atomicFallback")}</p>}
      {setupStep === 2 && <p className="direct-note">{t("demo.setupStepTwo")}</p>}
      {phase === "failure" && problem && <p className="direct-validation" role="alert">{problem}</p>}
      {mode === "disabled" && <p className="direct-status">{t("direct.trade.disabled")}</p>}
      <ReviewDetails review={review} units={units} />
    </TradeReviewDialog>}

    <TradingActivity notice={<>
      {pending && <div className="direct-pending" role={pendingToastHidden ? "status" : undefined}>
        <span>{t(uncertain ? "demo.pendingUnknown" : pendingCopy ?? "direct.history.pending")}{pollExhausted && <> · {t("demo.pollPaused")}</>}</span>
        {trade?.signature && <ExplorerLink signature={trade.signature} />}
        {pollExhausted && <button className="direct-linkButton" type="button" onClick={() => {
          pollAttempts.current = 0;
          setPollExhausted(false);
          setPollEpoch(value => value + 1);
          setPendingToastHidden(false);
        }}>{t("demo.checkTransaction")}</button>}
      </div>}
      {retryPreparation && !pending && !busy && !reviewVisible && !interrupted && mode === "active" &&
        <div className="direct-pending" role="status">
          <span>{problem ?? t("direct.trade.reviewExpired")}</span>
          <button type="button" className="direct-linkButton" onClick={() => retryReview(retryPreparation)}>{t("direct.progress.retry")}</button>
        </div>}
      {interrupted && <div className="direct-pending">
        <span>{t("direct.trade.interrupted")}</span>
        <button type="button" className="direct-linkButton" onClick={discard}>{t("direct.trade.discard")}</button>
      </div>}
    </>} open={!snapshot ? <p className="direct-note">{t(snapshotError ? "direct.error" : "direct.loading")}</p> :
          openOrders.length === 0 ? <p className="direct-note">{t("direct.orders.emptyTitle")}</p>
          : <ul className="direct-list direct-activityList">{openOrders.map(order => <li key={order.address}>
            <span className={order.side === "bid" ? "direct-buy" : "direct-sell"}>{sideLabel(order.side)}</span>
            <span>{units ? pricePerLotAtomsToPerStock(order.price, units) ?? "—" : "—"} {t("direct.form.priceUnitShort")}</span>
            <span>{order.remainingBase} dSTOCK</span>
            <button type="button" className="direct-button direct-buttonSecondary"
              disabled={selectionDisabled} onClick={() => onCancelOrder(order.address)}>{t("direct.trade.cancel")}</button>
          </li>)}</ul>}
      history={<>
        {historyError && <div className="direct-pending" role="status"><span>{t("demo.historyUnavailable")}</span>
          <button className="direct-linkButton" type="button" onClick={() => void loadHistory()}>{t("direct.progress.retry")}</button></div>}
        {!history ? !historyError && <p className="direct-note" role="status">{t("demo.historyLoading")}</p>
          : history.length === 0 ? !historyError && <p className="direct-note">{t("direct.history.empty")}</p>
          : <ul className="direct-list direct-activityList">{history.map(entry => <li key={entry.id}>
            <strong>{t(`direct.history.${entry.outcome}`)}</strong>
            <span>{entry.side ? sideLabel(userActionSide(entry.operation === "fill" ? entry.side : null, entry.side)) : "—"}</span>
            <time className="direct-meta" dateTime={new Date(entry.createdAt).toISOString()}>{getI18n().date(new Date(entry.createdAt), { dateStyle: "medium", timeStyle: "short" })}</time>
            {entry.signature && <ExplorerLink signature={entry.signature} />}
          </li>)}</ul>}
      </>}
      balances={balanceList} />
  </>;
}

function ExplorerLink({ signature }: { signature: string }) {
  return <a className="direct-meta direct-explorer" href={`https://explorer.solana.com/tx/${signature}?cluster=devnet`}
    target="_blank" rel="noreferrer">{t("direct.trade.signature")} ↗</a>;
}

function ReviewDetails({ review, units }: { review: TradeReview; units: MarketUnits | null }) {
  const { intent } = review;
  const actionSide = intentActionSide(intent);
  const tradeIntent = intent.operation === "create" || intent.operation === "fill" ? intent : null;
  const paysBase = reviewPaysBase(intent);
  const price = tradeIntent && units ? pricePerLotAtomsToPerStock(tradeIntent.price, units) : null;
  const amount = units && review.baseAtoms !== null ? baseAtomsToStock(review.baseAtoms, units) : null;
  const total = units && review.quoteAtoms !== null ? atomsToDecimal(review.quoteAtoms, units.quoteDecimals) : null;
  const refundIsBase = review.refundMint === DIRECT_DSTOCK_MINT;
  const refundDecimals = refundIsBase ? units?.baseDecimals : units?.quoteDecimals;
  const hasAmounts = amount !== null && total !== null;
  const pays = paysBase ? `${amount} dSTOCK` : `${total} dUSDC`;
  const receives = paysBase ? `${total} dUSDC` : `${amount} dSTOCK`;

  return <>
    <dl className="direct-fields direct-reviewFields">
      <dt>{t("demo.action")}</dt><dd>{actionSide ? sideLabel(actionSide) : t(intent.operation === "setup" ? "direct.trade.setup" : "direct.trade.cancel")}</dd>
      {intent.operation === "cancel" && review.order && <><dt>{t("direct.trade.orderAddress")}</dt>
        <dd title={review.order}>{shortenAddress(review.order, 6, 6)}</dd></>}
      {tradeIntent && <>
        <dt>{t("demo.orderType")}</dt><dd>{t(intent.operation === "fill" ? "demo.fill" : "demo.limit")}</dd>
        <dt>{t("demo.bookPrice")}</dt><dd>{price ?? "—"}</dd>
        <dt>{t("direct.form.amount")}</dt><dd>{amount ?? "—"} dSTOCK</dd>
        <dt>{t("direct.form.total")}</dt><dd>{total ?? "—"} dUSDC</dd>
        {hasAmounts && <>
          <dt>{t("direct.trade.pay")}</dt><dd>{pays}</dd>
          <dt>{t(intent.operation === "create" ? "direct.trade.receiveIfFilled" : "direct.trade.receive")}</dt><dd>{receives}</dd>
          {intent.operation === "create" && <><dt>{t("direct.trade.escrow")}</dt><dd>{pays}</dd></>}
        </>}
      </>}
      {review.refundAtoms !== null && <><dt>{t("direct.trade.refundEstimate")}</dt>
        <dd>{formatAtomsDisplay(review.refundAtoms, refundDecimals)} {refundIsBase ? "dSTOCK" : "dUSDC"}</dd></>}
      {(review.setupAccounts > 0 || review.makerState !== null) &&
        <><dt>{t("direct.trade.setup")}</dt><dd>{t("direct.trade.includedSetup")}</dd></>}
      {review.fee && <><dt>{t("demo.estimatedFee")}</dt><dd>{formatAtomsDisplay(review.fee, 9)} SOL</dd></>}
      {review.rent && BigInt(review.rent) > BigInt(0) && <><dt>{t("direct.trade.rent")}</dt><dd>{formatAtomsDisplay(review.rent, 9)} SOL</dd></>}
    </dl>
    <p className="direct-note">{t(intent.operation === "create" ? "direct.form.newOrderNotice"
      : intent.operation === "cancel" ? "direct.trade.cancelRefund"
        : intent.operation === "setup" ? "direct.progress.twoApprovals" : "direct.trade.fillRace")}</p>
  </>;
}
