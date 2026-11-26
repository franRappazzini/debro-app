"use client";

import { usePrivy } from "@privy-io/react-auth";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { getI18n } from "@/lib/i18n/index.mts";
import { isDevnetChain, DIRECT_DSTOCK_MINT } from "@/lib/debro-direct/config.mts";
import { decimalPriceToAtoms, parseIntent, type DirectIntent, type Side, type TradeResult, type TradeReview } from "@/lib/debro-direct/trading-intent.mts";
import type { DirectOrderDTO, DirectSnapshotDTO } from "@/lib/debro-direct/types.mts";
import { formatAtomsDisplay, shortenAddress } from "@/lib/debro-direct/view.mts";
import type { WalletCandidate } from "@/lib/debro-direct/wallet/contract.mts";
import type { DirectWalletState } from "@/lib/debro-direct/wallet/privy-adapter";
import { base64ToBytes } from "@/lib/debro-direct/wire.mts";

type ApiReply = { active: boolean; result: TradeResult | null; preview?: TradeReview; unsigned?: string; error?: string };
const { t } = getI18n();

const errorKeys = {
  "unauthenticated": "direct.trade.authRequired",
  "unauthorized-wallet": "direct.trade.association",
  "insufficient-sol": "direct.trade.insufficientSol",
  "INSUFFICIENT_TOKEN_BALANCE": "direct.trade.insufficientTokens",
  "MISSING_TOKEN_ACCOUNT": "direct.trade.setupNeeded",
  "MAKER_STATE_NOT_FOUND": "direct.trade.setupNeeded",
  "setup-required": "direct.trade.setupNeeded",
  "setup-complete": "direct.trade.setupDone",
  "amount-limit": "direct.trade.amountLimit",
  "daily-limit": "direct.trade.dailyLimit",
  "stale-order": "direct.trade.orderChanged",
  "ORDER_NOT_FOUND": "direct.trade.orderChanged",
  "ORDER_EXPIRED": "direct.trade.orderChanged",
  "ORDER_NOT_FILLABLE": "direct.trade.orderChanged",
  "INVALID_ORDER_QUANTITY": "direct.trade.orderChanged",
  "INVALID_PRICE": "direct.trade.invalidPrice",
  "trade-in-progress": "direct.trade.inProgress",
  "review-unavailable": "direct.trade.reviewExpired",
  "trading-disabled": "direct.trade.disabled",
  "simulation-failed": "direct.trade.simulationFailed",
} as const;

function errorText(error: unknown) {
  const code = error instanceof Error ? error.message : "";
  return t(errorKeys[code as keyof typeof errorKeys] ?? "direct.trade.unavailable");
}

const sideLabel = (side: Side) => t(side === "ask" ? "direct.trade.ask" : "direct.trade.bid");
const opLabel = (intent: DirectIntent) => {
  if (intent.operation === "setup") return t("direct.trade.setup");
  if (intent.operation === "cancel") return t("direct.trade.cancel");
  if (intent.operation === "create") return t(intent.side === "ask" ? "direct.trade.createAsk" : "direct.trade.createBid");
  return t(intent.side === "ask" ? "direct.trade.fillAsk" : "direct.trade.fillBid");
};

export function DirectOrderBook({ orders, wallet, disabled, onFill, onCancel }: {
  orders: readonly DirectOrderDTO[] | null;
  wallet?: string;
  disabled?: boolean;
  onFill?: (order: DirectOrderDTO) => void;
  onCancel?: (order: DirectOrderDTO) => void;
}) {
  return <section className="direct-card" aria-labelledby="direct-orders-title">
    <h2 id="direct-orders-title">{t("direct.section.orders")}</h2>
    {orders === null ? <p className="direct-status" role="status">{t("direct.error")}</p>
      : orders.length === 0 ? <div className="direct-empty">
        <strong>{t("direct.orders.emptyTitle")}</strong>
        <p>{t("direct.orders.emptyBody")}</p>
      </div>
      : <ul className="direct-list direct-orderList">
        {orders.map(order => {
          const owned = wallet === order.maker;
          const expired = order.lifecycle === "expired";
          const status = expired ? t("direct.trade.expired")
            : order.lifecycle === "partially-filled" ? t("direct.trade.partial") : t("direct.trade.open");
          return <li key={order.address}>
            <div>
              <strong>{sideLabel(order.side)} · {order.priceDisplay} {t("direct.trade.perLot")}</strong>
              <div className="direct-note">{status} · {order.remainingLots} {t("direct.trade.lotsUnit")} · {order.remainingBase} dSTOCK</div>
              <div className="direct-note">
                {owned ? t("direct.trade.yourOrder") : t("direct.table.maker")}{" "}
                <span title={order.maker}>{shortenAddress(order.maker)}</span>{" · "}
                <span title={order.address}>{shortenAddress(order.address)}</span>
              </div>
            </div>
            {owned && onCancel
              ? <button className="direct-button direct-buttonSecondary" type="button" disabled={disabled}
                  aria-label={t("direct.trade.cancel") + " " + shortenAddress(order.address)}
                  onClick={() => onCancel(order)}>{t("direct.trade.cancel")}</button>
              : onFill && !expired
                ? <button className="direct-button direct-buttonSecondary" type="button" disabled={disabled}
                    aria-label={opLabel({ operation: "fill", order: order.address, side: order.side, price: order.price, lots: "1" }) + " " + shortenAddress(order.address)}
                    onClick={() => onFill(order)}>{t("direct.trade.fill")}</button> : null}
          </li>;
        })}
      </ul>}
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
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [side, setSide] = useState<Side>("ask");
  const [price, setPrice] = useState("");
  const [lots, setLots] = useState("");
  const [fillOrder, setFillOrder] = useState<DirectOrderDTO | null>(null);
  const [fillLots, setFillLots] = useState("");
  const running = useRef(false);
  const mounted = useRef(false);
  const reviewHeading = useRef<HTMLHeadingElement>(null);
  const fillInput = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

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
    if (!response.ok) throw new Error(result.error ?? "trade-unavailable");
    if (result.result && result.result.review.wallet !== address || result.preview && result.preview.wallet !== address) {
      throw new Error("stale-wallet");
    }
    return result;
  }, [address, getAccessToken]);

  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/debro-direct/snapshot?wallet=" + encodeURIComponent(address), {
      cache: "no-store", signal: controller.signal,
    }).then(async response => {
      if (!response.ok) throw new Error();
      const data = await response.json() as DirectSnapshotDTO;
      if (data.walletAddress !== address) throw new Error();
      if (controller.signal.aborted) return;
      setSnapshot(data);
      setSnapshotError(false);
    }).catch(() => {
      if (!controller.signal.aborted) setSnapshotError(true);
    });
    return () => controller.abort();
  }, [address, reload]);

  const status = trade?.status;
  const tradeId = trade?.id;
  useEffect(() => {
    if (busy || mode !== "unknown" && status !== "pending" && !uncertain) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = async () => {
      try {
        const response = await api({ action: "status", id: tradeId }, controller.signal);
        if (controller.signal.aborted) return;
        setMode(response.active ? "active" : "disabled");
        setTrade(response.result);
        setUncertain(false);
        if (response.result?.status === "finalized") setReload(value => value + 1);
        if (response.result?.status === "pending") timer = setTimeout(check, 4500);
      } catch (error) {
        if (controller.signal.aborted) return;
        setProblem(errorText(error));
        if (status === "pending" || uncertain) timer = setTimeout(check, 7000);
      }
    };
    void check();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [api, busy, mode, status, tradeId, uncertain]);

  async function perform(action: () => Promise<void>) {
    if (running.current) return;
    running.current = true;
    setProblem(null);
    setBusy(true);
    try {
      await action();
    } catch (error) {
      if (mounted.current) setProblem(errorText(error));
    } finally {
      running.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  function prepare(intent: DirectIntent | null) {
    if (!intent) { setProblem(t("direct.trade.invalidInput")); return; }
    void perform(async () => {
      const response = await api({ action: "prepare", intent });
      if (!mounted.current) return;
      setMode(response.active ? "active" : "disabled");
      setTrade(response.result);
      setPreview(response.preview ?? null);
      setFillOrder(null);
    });
  }

  const review = preview ?? trade?.review;
  const reviewVisible = Boolean(review) && (preview !== null || status === "prepared" || status === "signing" || status === "pending");
  useEffect(() => {
    if (reviewVisible) reviewHeading.current?.focus();
  }, [reviewVisible]);

  function authorize() {
    if (mode !== "active" || !devnet || trade?.status !== "prepared") return;
    const id = trade.id;
    return perform(async () => {
      setUncertain(true);
      const permission = await api({ action: "authorize", id });
      if (!mounted.current) return;
      if (!permission.active || !permission.unsigned ||
        permission.result?.status !== "signing" || permission.result.id !== id) throw new Error("review-unavailable");
      setTrade(permission.result);
      const signed = await sign(base64ToBytes(permission.unsigned), address);
      if (!mounted.current) return;
      if (signed.status !== "structurally-valid-unverified" || !signed.signed) {
        const discarded = await api({ action: "discard", id });
        if (!mounted.current) return;
        setTrade(discarded.result);
        setUncertain(false);
        setProblem(t(signed.status === "rejected" ? "direct.wallet.rejected"
          : signed.status === "unsupported-wallet" ? "direct.wallet.unsupported" : "direct.trade.walletError"));
        return;
      }
      const bytes = btoa(String.fromCharCode(...signed.signed));
      const submitted = await api({ action: "submit", id, signed: bytes });
      if (!mounted.current) return;
      setTrade(submitted.result);
      setUncertain(!submitted.result);
      if (submitted.result?.status === "finalized") setReload(value => value + 1);
    });
  }

  function discard() {
    if (!tradeId) { setPreview(null); return; }
    void perform(async () => {
      const response = await api({ action: "discard", id: tradeId });
      if (!mounted.current) return;
      setTrade(response.result);
      setPreview(null);
    });
  }

  function onCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    prepare(parseIntent({ operation: "create", side, price: decimalPriceToAtoms(price), lots }));
  }
  function onFill(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!fillOrder) return;
    prepare(parseIntent({ operation: "fill", order: fillOrder.address, side: fillOrder.side, price: fillOrder.price, lots: fillLots }));
  }

  const actionDisabled = busy || uncertain || mode === "unknown" || reviewVisible;
  const setupReady = snapshot?.onboarding?.complete === true;
  return <>
    <p className="direct-status" role="status">
      {mode === "active" ? t("direct.trade.enabled")
        : mode === "disabled" ? t("direct.trade.disabled") : t("direct.trade.checking")}
      {!devnet && " " + t("direct.trade.unsupportedChain")}
    </p>
    <div className="direct-grid">
      <section className="direct-card" aria-labelledby="direct-balances-title">
        <h2 id="direct-balances-title">{t("direct.section.balances")}</h2>
        {snapshotError ? <p className="direct-status" role="alert">{t("direct.error")}</p>
          : snapshot?.tokens ? <dl className="direct-fields">
            {snapshot.lamports && <><dt>Devnet SOL</dt><dd>{formatAtomsDisplay(snapshot.lamports, 9)}</dd></>}
            {snapshot.tokens.map(token => <div className="direct-balanceRow" key={token.mint}>
              <dt>{token.symbol}</dt>
              <dd>{token.exists ? token.balanceDisplay : t("direct.balances.missing")}</dd>
            </div>)}
          </dl> : <p>{t("direct.loading")}</p>}
        <p className="direct-note">{setupReady ? t("direct.trade.setupDone") : t("direct.trade.setupHint")}</p>
        <div className="direct-actions">
          {!setupReady && <button className="direct-button" type="button" disabled={actionDisabled || !snapshot}
            onClick={() => prepare({ operation: "setup" })}>{t("direct.trade.setup")}</button>}
          <Link className="direct-button direct-buttonSecondary" href="/debro-direct/demo-tokens">{t("direct.nav.demoTokens")}</Link>
          <button className="direct-button direct-buttonSecondary" type="button" onClick={() => {
            setReload(value => value + 1);
            if (mode === "unknown") setUncertain(true);
          }}>{t("direct.refresh")}</button>
        </div>
      </section>
      <section className="direct-card" aria-labelledby="direct-create-title">
        <h2 id="direct-create-title">{t("direct.trade.create")}</h2>
        <form className="direct-form" onSubmit={onCreate}>
          <label>{t("direct.table.side")}<select value={side} onChange={event => setSide(event.target.value === "bid" ? "bid" : "ask")}>
            <option value="ask">{t("direct.trade.ask")}</option>
            <option value="bid">{t("direct.trade.bid")}</option>
          </select></label>
          <label>{t("direct.trade.priceInput")}
            <input required inputMode="decimal" maxLength={11} value={price} onChange={event => setPrice(event.target.value)} />
          </label>
          <label>{t("direct.trade.lotsInput")}
            <input required inputMode="numeric" maxLength={6} value={lots} onChange={event => setLots(event.target.value)} />
          </label>
          <p className="direct-note">{t("direct.trade.lotHint")}</p>
          <button className="direct-button" disabled={actionDisabled || !setupReady}>{t("direct.trade.review")}</button>
        </form>
      </section>
    </div>
    <DirectOrderBook orders={snapshot?.orders ?? initial?.orders ?? null} wallet={address} disabled={actionDisabled || !snapshot}
      onFill={order => {
        setFillOrder(order);
        setFillLots(order.remainingLots);
        requestAnimationFrame(() => fillInput.current?.focus());
      }} onCancel={order => prepare({ operation: "cancel", order: order.address })} />
    {fillOrder && <section className="direct-card" aria-labelledby="direct-fill-title">
      <h2 id="direct-fill-title">{opLabel({ operation: "fill", order: fillOrder.address, side: fillOrder.side, price: fillOrder.price, lots: fillLots })}</h2>
      <form className="direct-form" onSubmit={onFill}>
        <p className="direct-note">{fillOrder.priceDisplay} {t("direct.trade.perLot")} · {fillOrder.remainingLots} {t("direct.table.lots")}</p>
        <label>{t("direct.trade.lotsInput")}
          <input ref={fillInput} required inputMode="numeric" maxLength={6} value={fillLots} onChange={event => setFillLots(event.target.value)} />
        </label>
        <div className="direct-actions">
          <button className="direct-button" disabled={actionDisabled}>{t("direct.trade.review")}</button>
          <button className="direct-button direct-buttonSecondary" type="button" onClick={() => setFillOrder(null)}>{t("direct.trade.back")}</button>
        </div>
      </form>
    </section>}
    {reviewVisible && review && <section className="direct-card" aria-labelledby="direct-review-title">
      <h2 id="direct-review-title" ref={reviewHeading} tabIndex={-1}>{opLabel(review.intent)}</h2>
      <ReviewDetails review={review} />
      {status === "prepared" && mode === "active" && !preview && devnet &&
        <button className="direct-button" type="button" disabled={busy || uncertain} onClick={authorize}>{t("direct.trade.authorize")}</button>}
      {(preview || status === "prepared" || status === "signing") &&
        <button className="direct-button direct-buttonSecondary" type="button" disabled={busy || uncertain}
          onClick={discard}>{t("direct.trade.discard")}</button>}
    </section>}
    {busy && <p className="direct-status" role="status">{status === "signing" ? t("direct.trade.signing") : t("direct.trade.working")}</p>}
    {problem && <p className="direct-status" data-level="error" role="alert">{problem}</p>}
    {(status === "pending" || uncertain && !busy) && <p className="direct-status" role="status">{t("direct.trade.pending")}</p>}
    {status === "signing" && !busy && !uncertain && <p className="direct-status" role="status">{t("direct.trade.interrupted")}</p>}
    {status === "finalized" && <p className="direct-status" data-level="success" role="status">
      {t("direct.trade.finalized")}{" "}
      {trade?.review.intent.operation === "fill" && t(trade.closesOrder ? "direct.trade.filled" : "direct.trade.partialFilled")}
      {trade?.review.intent.operation === "cancel" && trade.refundAtoms &&
        <><br />{t("direct.trade.refund")} {formatAtomsDisplay(trade.refundAtoms)} {trade.review.refundMint === DIRECT_DSTOCK_MINT ? "dSTOCK" : "dUSDC"}</>}
    </p>}
    {status === "failed" && trade?.signature && <p className="direct-status" data-level="error" role="alert">{t("direct.trade.failed")}</p>}
    {trade?.signature && <p className="direct-meta">
      <a href={"https://explorer.solana.com/tx/" + trade.signature + "?cluster=devnet"}>{t("direct.trade.signature")} {shortenAddress(trade.signature, 8, 8)}</a>
    </p>}
  </>;
}

function ReviewDetails({ review }: { review: TradeReview }) {
  const { intent, wallet, maker, order } = review;
  const wa = intent.operation === "create" ? intent.side === "ask" : intent.operation === "fill" && intent.side === "bid";
  const operationTokens = (intent.operation === "create" || intent.operation === "fill") && review.baseAtoms && review.quoteAtoms;
  return <>
    <p className="direct-note">{t("direct.trade.simulated")}</p>
    <dl className="direct-fields direct-reviewFields">
      <dt>{t("direct.trade.payer")}</dt><dd>{wallet}</dd>
      {order && <><dt>{t("direct.trade.orderAddress")}</dt><dd>{order}</dd></>}
      {maker !== wallet && <><dt>{t("direct.table.maker")}</dt><dd>{maker}</dd></>}
      {review.makerState && <><dt>{t("direct.field.makerState")}</dt><dd>{review.makerState}</dd></>}
      {review.setupAccounts > 0 && <><dt>{t("direct.trade.tokenAccounts")}</dt><dd>{review.setupAccounts}</dd></>}
      {operationTokens && <>
        <dt>{t("direct.table.price")}</dt><dd>{formatAtomsDisplay(intent.price)} {t("direct.trade.perLot")}</dd>
        <dt>{t("direct.trade.lotsInput")}</dt><dd>{intent.lots}</dd>
        <dt>{t(intent.operation === "create" ? "direct.trade.escrow" : "direct.trade.pay")}</dt>
        <dd>{wa ? formatAtomsDisplay(review.baseAtoms!) + " dSTOCK" : formatAtomsDisplay(review.quoteAtoms!) + " dUSDC"}</dd>
        <dt>{t(intent.operation === "create" ? "direct.trade.receiveIfFilled" : "direct.trade.receive")}</dt>
        <dd>{wa ? formatAtomsDisplay(review.quoteAtoms!) + " dUSDC" : formatAtomsDisplay(review.baseAtoms!) + " dSTOCK"}</dd>
      </>}
      {review.refundAtoms && <><dt>{t("direct.trade.refundEstimate")}</dt><dd>{formatAtomsDisplay(review.refundAtoms)} {review.refundMint === DIRECT_DSTOCK_MINT ? "dSTOCK" : "dUSDC"}</dd></>}
      <dt>{t("direct.trade.fee")}</dt><dd>{formatAtomsDisplay(review.fee, 9)} SOL</dd>
      <dt>{t("direct.trade.rent")}</dt><dd>{formatAtomsDisplay(review.rent, 9)} SOL</dd>
      <dt>{t("direct.trade.availableSol")}</dt><dd>{formatAtomsDisplay(review.sol, 9)} SOL</dd>
    </dl>
    {intent.operation === "fill" && <p className="direct-note">{t("direct.trade.fillRace")}</p>}
    {intent.operation === "cancel" && <p className="direct-note">{t("direct.trade.cancelRefund")}</p>}
  </>;
}
