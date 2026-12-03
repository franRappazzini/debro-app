"use client";

import { usePrivy } from "@privy-io/react-auth";
import { useSignTransaction, useWallets } from "@privy-io/react-auth/solana";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Button, FinancialText, InvestmentTicket, StateMessage, type TradeSide } from "@/components/ui";
import { portfolioOptions } from "@/lib/data/portfolio.mts";
import { readCanaryReviewDiagnostic, type CanaryReviewDiagnostic } from "@/lib/transactions/canary-review-diagnostics.mts";
import type { IntentStatus } from "@/lib/transactions/intent.mts";
import { signApprovedPrivyTransaction } from "@/lib/transactions/privy-signing.mts";
import { getI18n } from "@/lib/i18n/index.mts";
import {
  createInvestmentQuoteReader, createLatestInvestmentRequest, exactInputRequest, freshInvestmentQuote,
  investmentBalance, investmentOperationState, investmentTermsChanged, parseInvestmentInput, percentages, type BalanceEvidence,
  type InvestmentQuote, type Percentage, type PreviewRequest, type QuoteIssue,
} from "@/lib/transactions/investment-preview.mts";
import { useWalletSession } from "./wallet-session";
import { InvestmentPlanDiagnostics } from "./investment-plan-diagnostics";

const readQuote = createInvestmentQuoteReader();
const debounceMs = 500;
const currentTime = () => Date.now();

type ReviewedQuote = InvestmentQuote & {
  verifiedCosts?: { additionalFees: string; total: string };
  approval?: { operationId: string; commitment: string };
};

async function canaryAction(wallet: string, action: string, input: object = {}) {
  const response = await fetch("/api/trading/canary-operation", {
    method: "POST", credentials: "same-origin", cache: "no-store",
    headers: { "content-type": "application/json" }, body: JSON.stringify({ wallet, action, ...input }),
  });
  if (!response.ok) throw new Error("canary-operation-unavailable");
  return response.json();
}

type Props = {
  asset: PreviewRequest["asset"] & { symbol: string; name: string };
  logo: ReactNode;
  balanceEvidence?: BalanceEvidence;
};

export default function InvestmentOrder(props: Props) {
  const session = useWalletSession();
  const selectedWallet = session?.selected?.address ?? null;
  const wireBalances = session?.investmentBalances;
  const canaryBalances = wireBalances?.assetId === props.asset.assetId ? wireBalances : undefined;
  const stock = canaryBalances?.sell.mintEvidence;
  const sell = canaryBalances && stock ? { ...canaryBalances.sell, mintEvidence: { ...stock,
    clock: { ...stock.clock, slot: BigInt(stock.clock.slot), unixTimestamp: BigInt(stock.clock.unixTimestamp) },
  } } : undefined;
  const balance = props.balanceEvidence;
  return <Order key={JSON.stringify([props.asset.assetId, props.asset.mint, props.asset.tokenProgram, props.asset.decimals,
    selectedWallet, balance?.cluster, balance?.wallet, balance?.mint, balance?.availableAtoms,
    balance?.mintEvidence?.multiplier, balance?.mintEvidence?.scaled])}
    {...props} wallet={selectedWallet} verifiedBuy={canaryBalances && { ...canaryBalances.buy, mintEvidence: undefined }}
    verifiedSell={sell} planningAvailable={canaryBalances?.planningAvailable === true} />;
}

function Order({ asset, logo, wallet, balanceEvidence, verifiedBuy, verifiedSell, planningAvailable }: Props & {
  wallet: string | null; verifiedBuy?: BalanceEvidence; verifiedSell?: BalanceEvidence; planningAvailable: boolean;
}) {
  const { t, decimal, plural, number } = getI18n();
  const { user, authenticated } = usePrivy();
  const { wallets } = useWallets();
  const { signTransaction } = useSignTransaction();
  const queryClient = useQueryClient();
  const [operation, setOperation] = useState<{ id?: string; state: IntentStatus | "unavailable" }>();
  const confirming = useRef(false);
  const canary = (process.env.NEXT_PUBLIC_DEBRO_CANARY === "true" || Boolean(verifiedBuy)) && asset.assetId === "aaplx";
  const operationId = operation?.id;
  const operationState = operation?.state;
  useEffect(() => {
    if (!canary || !wallet || (operationState && !["prepared", "signing", "pending"].includes(operationState))) return;
    let canceled = false;
    let timeout: ReturnType<typeof setTimeout>;
    async function check() {
      try {
        const result = operationId
          ? await canaryAction(wallet!, "status", { operationId })
          : await canaryAction(wallet!, "current");
        if (canceled) return;
        const id = operationId ?? result.operationId;
        if (id && result.status !== operationState && !confirming.current) {
          setOperation({ id, state: result.status });
          if (result.status === "finalized" || result.status === "expired") void queryClient.invalidateQueries({ queryKey: portfolioOptions.queryKey });
        }
      } catch {
        // Keep the latest durable state visible during intermittent failures.
      }
      if (!canceled) timeout = setTimeout(check, 8_000);
    }
    timeout = setTimeout(check, operationId ? 1000 : 0);
    return () => { canceled = true; clearTimeout(timeout); };
  }, [canary, wallet, operationId, operationState, queryClient]);
  const [side, setSide] = useState<TradeSide>("buy");
  const [amount, setAmount] = useState("");
  const [percent, setPercent] = useState<Percentage>();
  const [shortcut, setShortcut] = useState<string>();
  const [preview, setPreview] = useState<InvestmentQuote>();
  const [review, setReview] = useState<ReviewedQuote>();
  const [updated, setUpdated] = useState(false);
  const [diagnostic, setDiagnostic] = useState<CanaryReviewDiagnostic>();
  const [issue, setIssue] = useState<QuoteIssue>();
  const [pending, setPending] = useState(false);
  const [now, setNow] = useState(currentTime);
  const [requests] = useState(() => createLatestInvestmentRequest(async (request: PreviewRequest & { reviewWallet?: string }, signal) => {
    if (!("inputAtoms" in request.input) || !request.reviewWallet) return readQuote(request, signal);
    const began = currentTime();
    try {
      const response = await fetch("/api/trading/canary-review", {
        method: "POST", cache: "no-store", credentials: "same-origin", signal,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ assetId: request.asset.assetId, wallet: request.reviewWallet, direction: request.direction,
          inputAtoms: request.input.inputAtoms, key: crypto.randomUUID() }),
      });
      if (response.status === 401) return { issue: "sessionExpired" as const };
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        return { issue: response.status === 429 ? "rateLimited" as const : "orderUnavailable" as const,
          diagnostic: readCanaryReviewDiagnostic(body?.diagnostic) };
      }
      const { terms, presentedAt, canConfirm, operationId, commitment } = await response.json();
      const { display } = terms;
      const deadline = Math.min(terms.expiresAt, began + terms.expiresAt - presentedAt);
      const quote: ReviewedQuote = {
        assetId: asset.assetId, direction: request.direction, inputAtoms: terms.inputAtoms, outputAtoms: terms.outputAtoms,
        minimumAtoms: terms.minimumOutputAtoms, input: display.input, output: display.output, minimum: display.minimum,
        price: display.orderPrice, tradingRate: display.tradingRate, presentedAt, quoteUntil: deadline, mintUntil: deadline,
        ...(canConfirm === true ? { approval: { operationId, commitment } } : {}),
        ...(display.additionalFees === "0" && typeof display.totalSettlement === "string" ?
          { verifiedCosts: { additionalFees: display.additionalFees, total: display.totalSettlement } } : {}),
      };
      return { quote };
    } catch {
      return { issue: "orderUnavailable" as const };
    }
  }));
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const headingId = useId();
  const inputId = useId();
  const focusNext = useRef<"review" | "input" | null>(null);
  const reviewing = Boolean(review);
  const buying = side === "buy";

  useEffect(() => {
    function onVisibility() {
      setNow(currentTime());
      if (document.hidden) {
        clearTimeout(timer.current);
        requests.cancel();
        setPending(false);
      }
    }
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      clearTimeout(timer.current);
      requests.cancel();
    };
  }, [requests]);

  const evidenceFor = (direction: TradeSide) => (direction === "buy" ? verifiedBuy : verifiedSell) ?? balanceEvidence;
  const currentEvidence = evidenceFor(side);
  const displayed = review ?? preview;
  useEffect(() => {
    if (!displayed && !currentEvidence) return;
    let timeout: ReturnType<typeof setTimeout>;
    function tick() {
      const time = currentTime();
      setNow(time);
      const deadlines = [displayed?.quoteUntil, displayed?.mintUntil, currentEvidence?.validUntil,
        currentEvidence?.mintEvidence?.validUntil].filter((deadline): deadline is number => deadline !== undefined && deadline > time);
      if (deadlines.length) timeout = setTimeout(tick, Math.min(1_000, Math.min(...deadlines) - time));
    }
    // The request and balance check also revalidate synchronously on action.
    timeout = setTimeout(tick, 0);
    return () => clearTimeout(timeout);
  }, [displayed, currentEvidence]);

  useEffect(() => {
    if (focusNext.current === "review") document.getElementById(headingId)?.focus();
    if (focusNext.current === "input") document.getElementById(inputId)?.focus();
    focusNext.current = null;
  }, [reviewing, headingId, inputId]);

  const balance = investmentBalance(asset, side, wallet, evidenceFor(side), now);
  const parsed = parseInvestmentInput(amount, side);
  function buildRequest(text: string, direction: TradeSide, raw?: string): PreviewRequest | null {
    const funds = investmentBalance(asset, direction, wallet, evidenceFor(direction), currentTime());
    if (raw) return funds && BigInt(raw) <= funds.available ? { asset, direction, input: { inputAtoms: raw } } : null;
    const input = parseInvestmentInput(text, direction);
    if (input.kind !== "valid") return null;
    if (funds && input.input.inputAtoms !== undefined && BigInt(input.input.inputAtoms) > funds.available) return null;
    return { asset, direction, input: input.input };
  }

  async function requestPrice(request: PreviewRequest, previous?: InvestmentQuote, requiresBalance = Boolean(shortcut)) {
    if (document.hidden) return;
    setPending(true);
    setIssue(undefined);
    setDiagnostic(undefined);
    const result = await requests.run({ ...request, reviewWallet: previous && canary ? wallet ?? undefined : undefined });
    if (!result) return;
    setPending(false);
    const time = currentTime();
    setNow(time);
    if ("issue" in result) {
      setIssue(result.issue);
      if ("diagnostic" in result) setDiagnostic(result.diagnostic);
      if (result.issue === "sessionExpired") {
        setReview(undefined);
        setPreview(undefined);
        setUpdated(false);
      }
      return;
    }
    const quote: ReviewedQuote = result.quote;
    if (!freshInvestmentQuote(quote, time)) {
      setIssue("expired");
      return;
    }
    const funds = investmentBalance(asset, request.direction, wallet, evidenceFor(request.direction), time);
    if (requiresBalance && !funds) {
      setIssue("balanceExpired");
      return;
    }
    if (funds && BigInt(quote.inputAtoms) > funds.available) {
      setIssue(request.direction === "buy" ? "insufficientFunds" : "insufficientQuantity");
      return;
    }
    if (!previous) {
      setPreview(quote);
      return;
    }
    if (!review) focusNext.current = "review";
    setPreview(quote);
    setOperation(current => current && ["prepared", "signing", "pending"].includes(current.state) ? current : undefined);
    setReview(quote);
    setUpdated(investmentTermsChanged(previous, quote));
  }

  function edit(text: string, direction: TradeSide, portion?: { percent: Percentage; atoms: string }) {
    clearTimeout(timer.current);
    requests.cancel();
    setPending(false);
    setIssue(undefined);
    setDiagnostic(undefined);
    setPreview(undefined);
    setSide(direction);
    setAmount(text);
    setShortcut(portion?.atoms);
    setPercent(portion?.percent);
    setNow(currentTime());
    const request = buildRequest(text, direction, portion?.atoms);
    if (request && !document.hidden) {
      setPending(true);
      timer.current = setTimeout(() => { void requestPrice(request, undefined, Boolean(portion)); }, debounceMs);
    }
  }

  function refresh() {
    if (review) {
      if (shortcut && !buildRequest(amount, side, shortcut)) {
        setIssue("balanceExpired");
        return;
      }
      void requestPrice({ asset, direction: side, input: { inputAtoms: review.inputAtoms } }, review);
      return;
    }
    const request = buildRequest(amount, side, shortcut);
    if (request) void requestPrice(request);
  }

  function openReview() {
    const request = buildRequest(amount, side, shortcut);
    if (!request || !preview) return;
    if (!freshInvestmentQuote(preview, currentTime())) {
      setNow(currentTime());
      return;
    }
    void requestPrice(exactInputRequest(request, preview), preview);
  }

  async function confirm() {
    if (confirming.current || !authenticated || !user || !wallet || !review?.approval ||
        !freshInvestmentQuote(review, currentTime())) return;
    const connected = wallets.find(entry => entry.address === wallet);
    if (!connected) { setOperation({ state: "unavailable" }); return; }
    confirming.current = true;
    const approval = review.approval;
    const params = { operationId: approval.operationId };
    let submitting = false;
    let approved = false;
    setOperation({ id: approval.operationId, state: "signing" });
    try {
      const result = await canaryAction(wallet, "approve", approval);
      approved = true;
      if (result.status !== "prepared" && result.status !== "signing") {
        setOperation({ id: approval.operationId, state: result.status });
        return;
      }
      const packet = await canaryAction(wallet, "sign", params);
      if (currentTime() >= packet.expiresAt) throw new Error("expired-canary-packet");
      const chain = "solana:mainnet";
      const signed = await signApprovedPrivyTransaction({
        authenticatedUserId: user.id, verifiedAssociatedAddresses: [wallet], selectedAddress: wallet,
        wallet: { address: connected.address, standardWallet: connected.standardWallet,
          signTransaction: input => signTransaction({ ...input, wallet: connected }) },
        chain, encodedTransaction: packet.transaction, expected: packet.expected,
        approval: { userId: user.id, wallet, chain, messageCommitment: packet.messageCommitment },
      });
      submitting = true;
      await canaryAction(wallet, "submit", { ...params, signedTransaction: btoa(String.fromCharCode(...signed)) });
      setOperation({ id: approval.operationId, state: "pending" });
    } catch {
      setOperation(submitting ? { id: approval.operationId, state: "pending" } :
        approved ? { id: approval.operationId, state: "signing" } : { state: "unavailable" });
    } finally {
      confirming.current = false;
    }
  }

  function back() {
    requests.cancel();
    setPending(false);
    setIssue(undefined);
    setDiagnostic(undefined);
    setReview(undefined);
    setUpdated(false);
    setNow(currentTime());
    focusNext.current = "input";
  }

  const diagnosticDetails = canary && wallet && diagnostic && (
    <details className="ds-ticket__message">
      <summary>{t("investment.previewDiagnostics")}</summary>
      <code style={{ overflowWrap: "anywhere" }}>
        {[diagnostic.code, diagnostic.phase, diagnostic.reason, diagnostic.profileReason].filter(Boolean).join(" / ")}
      </code>
      {diagnostic.metadata && <dl>{Object.entries(diagnostic.metadata).map(([name, value]) => (
        <div key={name} className="flex justify-between gap-2"><dt>{name}</dt><dd>{value}</dd></div>
      ))}</dl>}
    </details>
  );

  const balanceInvalid = Boolean(shortcut && (!balance || BigInt(shortcut) > balance.available));
  const live = displayed && !balanceInvalid && freshInvestmentQuote(displayed, now);
  const statusIssue = issue ??
    (balanceInvalid ? "balanceExpired" : displayed && !live ? "expired" : undefined);
  const retry = statusIssue !== "sessionExpired" && statusIssue !== "invalidAmount" &&
    statusIssue !== "insufficientFunds" && statusIssue !== "insufficientQuantity" && statusIssue !== "balanceExpired";
  const formatAmount = (value: string, cash: boolean) => decimal(value, {
    minimumFractionDigits: cash ? 2 : 0, maximumFractionDigits: 20,
  });
  const denomination = (cash: boolean) => cash ? "USDC" : asset.symbol;
  const format = (value: string, cash: boolean) => formatAmount(value, cash) + " " + denomination(cash);
  const moneyPrice = displayed && (displayed.price === "0" ? "< " + format("0.000000000001", true)
    : decimal(displayed.price, { minimumFractionDigits: 2, maximumFractionDigits: /^0\.0/u.test(displayed.price) ? 12 : 4 }) + " USDC");
  const buyingLabel = t(buying ? "broker.buy" : "broker.sell");
  const amountLabel = t(buying ? "investment.buyAmount" : "investment.sellAmount");
  const outputLabel = t(buying ? "investment.estimatedShares" : "investment.estimatedProceeds");
  const shared = { logo, ticker: asset.symbol, name: asset.name };
  const financial = (value: string | undefined | false) => value
    ? <FinancialText>{value}</FinancialText>
    : <span aria-label={t("investment.estimateUnavailable")}>—</span>;
  const estimatedRows = [
    { label: t(review?.verifiedCosts ? "investment.verifiedOrderPrice" : review ? "investment.orderPrice" : "investment.estimatedPrice"), value: financial((review || live) && moneyPrice) },
    { label: outputLabel, value: financial((review || live) && displayed ? format(displayed.output, !buying) : undefined) },
  ];

  if (review) {
    const seconds = Math.max(1, Math.ceil((Math.min(review.quoteUntil, review.mintUntil) - now) / 1000));
    const fees = t("investment.feesUnconfirmed");
    const orderState = operation && investmentOperationState(operation.state);
    const requested = !buying && !shortcut && parsed.kind === "valid" && "inputQuantity" in parsed.input &&
      parsed.input.inputQuantity !== review.input ? parsed.input.inputQuantity : undefined;
    return <InvestmentTicket {...shared} kind="review" title={t("investment.review")} headingId={headingId}
      back={{ label: t("investment.back"), run: back }} sideLabel={buyingLabel} primaryLabel={amountLabel}
      primary={formatAmount(review.input, buying)} denomination={denomination(buying)} rows={[
        ...(requested ? [{ label: t("investment.requestedQuantity"), value: financial(format(requested, false)) }] : []),
        ...estimatedRows,
        ...(review.minimum === "0" ? [] : [{ label: t(review.verifiedCosts
          ? buying ? "investment.verifiedMinimumShares" : "investment.verifiedMinimumProceeds"
          : buying ? "investment.minimumShares" : "investment.minimumProceeds"),
          value: financial(format(review.minimum, !buying)) }]),
        { label: t("investment.tradingCosts"), value: review.tradingRate ? <>
          <FinancialText>{decimal(review.tradingRate, { style: "percent", maximumFractionDigits: 2 })}</FinancialText>
          <span className="ds-ticket__qualifier">{t(review.verifiedCosts ? "investment.verifiedFeeRate" : "investment.indicativeFeeRate")}</span>
        </> : fees },
        { label: t("investment.additionalFees"), value: review.verifiedCosts ? financial(format(review.verifiedCosts.additionalFees, true)) : fees },
        { label: t(buying ? "investment.totalBuy" : "investment.totalSell"), value: review.verifiedCosts ? financial(format(review.verifiedCosts.total, true)) : t("investment.totalUnconfirmed") },
      ]}
      validity={<>
        {orderState && <p className="ds-ticket__message" role="status">{t(orderState.title)}</p>}
        {live && !statusIssue && !pending && <p className="ds-ticket__message">{plural("investment.validFor", seconds)}</p>}
        {updated && live && !statusIssue && !pending && <p className="ds-ticket__message" role="status">{t("investment.updated")}</p>}
        {pending && <p className="ds-ticket__message" role="status">{t("investment.loading")}</p>}
        {statusIssue && <StateMessage kind={statusIssue === "expired" ? "stale" : "unavailable"}
          title={t(`investment.${statusIssue}`)}
          action={retry && <Button variant="secondary" size="sm" loading={pending} onClick={refresh}>{t("investment.refresh")}</Button>} />}
        {diagnosticDetails}
      </>}
      instrumentNote={t("investment.instrumentNote")} notice={review.approval ? "" : t(review.verifiedCosts ? "investment.confirmationUnavailable" : "investment.tradingUnavailable")}
      confirm={t(buying ? "investment.confirmBuy" : "investment.confirmSell")}
      confirmation={review.approval ? { label: t(buying ? "investment.confirmBuy" : "investment.confirmSell"),
        run: () => void confirm(), disabled: !live || Boolean(statusIssue) || pending || Boolean(operation?.id) } : undefined} />;
  }

  const insufficient = Boolean(balance && parsed.kind === "valid" && parsed.input.inputAtoms !== undefined &&
    BigInt(parsed.input.inputAtoms) > balance.available);
  const needsPrice = !live && (Boolean(shortcut) || parsed.kind === "valid") && !insufficient && retry;
  const message = pending ? t("investment.loading") : statusIssue ? t(`investment.${statusIssue}`)
    : live ? t("investment.available")
    : parsed.kind !== "valid" ? t(buying ? "investment.enterAmount" : "investment.enterQuantity") : undefined;
  const planAtoms = !insufficient && buying && parsed.kind === "valid" ? shortcut ?? parsed.input.inputAtoms : undefined;
  return <InvestmentTicket {...shared} kind="edit" side={side} changeSide={direction => {
    if (direction !== side) edit("", direction);
  }} sideLabel={t("detail.side")} buy={t("broker.buy")} sell={t("broker.sell")}
    field={{ id: inputId, value: amount, label: amountLabel, denomination: denomination(buying),
      change: text => edit(text, side), error: insufficient ? t("investment.insufficientFunds")
        : parsed.kind === "invalid" || statusIssue === "invalidAmount" ? t("investment.invalidAmount") : undefined }}
    balance={{ label: t(buying ? "detail.availableBalance" : "investment.availableQuantity"),
      value: balance ? format(balance.display, buying) : t("detail.balanceUnavailable") }}
    percentageLabel={t("detail.percentage")} percentages={percentages.map(value => ({
      label: value === 100 ? t("detail.max") : number(value / 100, { style: "percent" }),
      disabled: !balance?.portion(value),
      selected: value === percent,
      run: () => {
        const portion = investmentBalance(asset, side, wallet, evidenceFor(side), currentTime())?.portion(value);
        if (portion) edit(portion.text, side, { percent: value, atoms: portion.inputAtoms });
      },
    }))}
    rows={[...estimatedRows, { label: t("investment.orderType"), value: t("investment.market") }]}
    status={<><p className="ds-ticket__message" role="status">{operation
      ? t(investmentOperationState(operation.state).title) : message}</p>{diagnosticDetails}
      {canary && wallet && planningAvailable && buying &&
        <InvestmentPlanDiagnostics key={planAtoms ?? ""} wallet={wallet} inputAtoms={planAtoms} symbol={asset.symbol} />}
    </>}
    action={{ label: t(!pending && (needsPrice || (live && statusIssue && retry)) ? "investment.refresh" : "investment.review"),
      disabled: (!live && !needsPrice) || (Boolean(statusIssue) && !retry), loading: pending,
      run: statusIssue || !live ? refresh : openReview }}
  />;
}
