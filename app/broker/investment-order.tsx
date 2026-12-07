"use client";

import Link from "next/link";
import { usePrivy } from "@privy-io/react-auth";
import { useSignTransaction, useWallets } from "@privy-io/react-auth/solana";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { privateJson } from "@/lib/data/queries.mts";
import type { InvestmentBalances } from "@/lib/portfolio/holdings.mts";
import { claimCompletion, completesActiveInvestment, completionKey } from "@/lib/transactions/investment-completion.mts";
import InvestmentCompletion from "./investment-completion";
import { useEffect, useEffectEvent, useId, useRef, useState, type ReactNode } from "react";
import { Button, CompactControl, CompactControlGroup, FinancialText, Icon, Input, InvestmentTicket, StateMessage, type TradeSide } from "@/components/ui";
import { automaticSlippage, signedPriceImpactBps, slippageLimits, slippageWarningVisible, type SlippageSetting } from "@/lib/transactions/slippage-settings.mts";
import { refreshAfterSettlement } from "@/lib/data/portfolio.mts";
import { readCanaryReviewDiagnostic, type CanaryReviewDiagnostic } from "@/lib/transactions/canary-review-diagnostics.mts";
import { investmentUiToRawAtoms } from "@/lib/xstocks/mint-amounts.mts";
import type { InvestmentPresentation } from "@/lib/transactions/investment-presentation.mts";
import type { GeneralCanaryOrder } from "@/lib/transactions/mainnet-canary.mts";
import type { IntentStatus } from "@/lib/transactions/intent.mts";
import { PrivySigningFailure, privySigningWallet, signApprovedPrivyTransaction } from "@/lib/transactions/privy-signing.mts";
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
const extendedProcessingMs = 25_000;
const currentTime = () => Date.now();
function rawInvestmentQuantity(input: string, mint: NonNullable<BalanceEvidence["mintEvidence"]>, now: number) {
  try { return investmentUiToRawAtoms(input, mint, now); } catch { return undefined; }
}

type ReviewedQuote = InvestmentQuote & {
  verifiedCosts?: { total: string };
  approval?: { operationId: string; commitment: string; messageCommitment?: string };
  execution?: GeneralCanaryOrder["execution"]["display"];
  requestInputAtoms?: string;
  costs?: InvestmentPresentation["costs"];
  authorizationDeadline?: number;
  requestedSlippageBps?: number;
  slippageBps?: number;
  priceImpactBps?: number;
  priceImpactFavorable?: boolean;
};

/** Percent text to exact basis points. 0.01% is one basis point. */
function parseSlippagePercent(text: string): number | undefined {
  if (!/^\d+(?:\.\d{0,2})?$/u.test(text)) return undefined;
  const [whole, fraction = ""] = text.split(".");
  const bps = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  return Number.isSafeInteger(bps) && bps >= slippageLimits.minimumBps && bps <= slippageLimits.maximumBps ? bps : undefined;
}

function reviewedQuote({ terms, presentedAt, canConfirm, operationId, commitment, messageCommitment, execution, requestInputAtoms, presentation, authorization }: {
  terms: { inputAtoms: string; outputAtoms: string; minimumOutputAtoms: string; expiresAt: number; display: GeneralCanaryOrder["display"];
    requestedSlippageBps?: number | null; returnedSlippageBps?: number | null; priceImpactBps?: number; priceImpactFavorable?: boolean };
  presentedAt: number; canConfirm: boolean; operationId: string; commitment: string; messageCommitment?: string;
  execution?: ReviewedQuote["execution"]; requestInputAtoms?: string;
  presentation?: InvestmentPresentation; authorization?: { deadline: number };
}, assetId: string, direction: TradeSide, began: number): ReviewedQuote {
  const shown = presentation ?? terms;
  const { display } = shown;
  const deadline = Math.min(terms.expiresAt, began + terms.expiresAt - presentedAt);
  const requestedSlippageBps = typeof shown.requestedSlippageBps === "number" ? shown.requestedSlippageBps : undefined;
  const slippageBps = typeof shown.returnedSlippageBps === "number" ? shown.returnedSlippageBps : undefined;
  const priceImpactBps = typeof shown.priceImpactBps === "number" ? shown.priceImpactBps : undefined;
  return { assetId, direction, inputAtoms: terms.inputAtoms, outputAtoms: shown.outputAtoms,
    minimumAtoms: shown.minimumOutputAtoms, input: display.input, output: display.output, minimum: display.minimum,
    price: display.orderPrice, tradingRate: display.tradingRate, presentedAt, quoteUntil: deadline, mintUntil: deadline,
    ...(canConfirm ? { approval: { operationId, commitment, messageCommitment } } : {}), execution, requestInputAtoms, costs: presentation?.costs, authorizationDeadline: authorization?.deadline,
    ...(requestedSlippageBps === undefined ? {} : { requestedSlippageBps }),
    ...(slippageBps === undefined ? {} : { slippageBps }),
    ...(priceImpactBps === undefined ? {} : { priceImpactBps, priceImpactFavorable: shown.priceImpactFavorable === true }),
    ...(display.additionalFees === "0" && typeof display.totalSettlement === "string" ?
      { verifiedCosts: { total: display.totalSettlement } } : {}) };
}

type OrderAmounts = { input: string; output: string; direction: TradeSide };
type Operation = {
  id?: string; state: IntentStatus | "unavailable"; stage?: ExecutionStage; fundingId?: string;
  expiredUnsubmitted?: boolean; canResumeSigning?: boolean; uncertain?: boolean; declined?: boolean;
  settlement?: OrderAmounts & { additional: string | null; sponsored: boolean; scaled: boolean; nativeCosts?: string };
  summary?: OrderAmounts;
  submittedAt?: number;
  observedAt?: number;
};
type ExecutionStage = "reviewing-terms" | "funding-authorization" | "funding-pending" | "funding-finalized" |
  "refreshed-investment-review" | "investment-pending" | "investment-finalized" | "partial-completion" | "recovery-required";

async function canaryAction(wallet: string | null, action: string, input: object = {}, signal?: AbortSignal) {
  const response = await fetch("/api/trading/canary-operation", {
    method: "POST", credentials: "same-origin", cache: "no-store",
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(30_000),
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
  const balancesQuery = useQuery({
    queryKey: ["private", "investment-balances", selectedWallet],
    queryFn: ({ signal }): Promise<InvestmentBalances> => privateJson("/api/trading/canary-balance", signal),
    enabled: process.env.NEXT_PUBLIC_DEBRO_CANARY === "true" && !!selectedWallet && props.asset.assetId === "aaplx",
    staleTime: 15_000, refetchInterval: 20_000, retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false,
  });
  const wireBalances = balancesQuery.isError ? undefined : balancesQuery.data;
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
    verifiedSell={sell} planningAvailable={canaryBalances?.planningAvailable === true}
    confirmationAvailable={canaryBalances?.confirmationAvailable === true} />;
}

function Order({ asset, logo, wallet, balanceEvidence, verifiedBuy, verifiedSell, planningAvailable, confirmationAvailable }: Props & {
  wallet: string | null; verifiedBuy?: BalanceEvidence; verifiedSell?: BalanceEvidence; planningAvailable: boolean; confirmationAvailable: boolean;
}) {
  const { t, decimal, plural, number, date } = getI18n();
  const { user, authenticated } = usePrivy();
  const { wallets } = useWallets();
  const { signTransaction } = useSignTransaction();
  const queryClient = useQueryClient();
  const [operation, setOperation] = useState<Operation>();
  const [completion, setCompletion] = useState<{ key: string; settlement: NonNullable<Operation["settlement"]> }>();
  const costPrices = useQuery({ queryKey: ["private", "settled-cost-reference"],
    queryFn: ({ signal }): Promise<{ solUsd: number; usdcUsd: number }> => privateJson("/api/trading/reference-costs", signal),
    enabled: completion?.settlement.nativeCosts !== undefined && completion.settlement.nativeCosts !== "0",
    staleTime: 60_000, retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false });
  const [dismissedId, setDismissedId] = useState<string>();
  const [statusReady, setStatusReady] = useState(false);
  const dismissalKey = `debro:investment:dismissed:${asset.assetId}:${user?.id ?? ""}`;
  function dismiss(id: string) {
    try { sessionStorage.setItem(dismissalKey, id); } catch { /* Private browsing can disable storage. */ }
    setDismissedId(id);
    setSigningIssue(undefined);
  }
  const confirming = useRef(false);
  const signingAttempt = useRef<AbortController | null>(null);
  const activeFundingId = useRef<string | null>(null);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; activeFundingId.current = null; signingAttempt.current?.abort(); };
  }, [authenticated, user?.id]);
  const [signingInProgress, setSigningInProgress] = useState(false);
  const [signingIssue, setSigningIssue] = useState<"signingCancelled" | "signingTimedOut" | "signingUnavailable">();
  const canary = (process.env.NEXT_PUBLIC_DEBRO_CANARY === "true" || Boolean(verifiedBuy)) && asset.assetId === "aaplx";
  const [side, setSide] = useState<TradeSide>("buy");
  const [amount, setAmount] = useState("");
  const [percent, setPercent] = useState<Percentage>();
  const [shortcut, setShortcut] = useState<string>();
  const [slippage, setSlippage] = useState<SlippageSetting>(automaticSlippage);
  const [customSlippage, setCustomSlippage] = useState("1.00");
  const [slippageTouched, setSlippageTouched] = useState(false);
  const [preview, setPreview] = useState<ReviewedQuote>();
  const [review, setReview] = useState<ReviewedQuote>();
  const [updated, setUpdated] = useState(false);
  const [diagnostic, setDiagnostic] = useState<CanaryReviewDiagnostic>();
  const [issue, setIssue] = useState<QuoteIssue>();
  const [pending, setPending] = useState(false);
  const [now, setNow] = useState(currentTime);
  const [requests] = useState(() => createLatestInvestmentRequest(async (request: PreviewRequest & {
    executable?: { wallet: string; key: string }; planWallet?: string; plannedInput?: string; slippage?: SlippageSetting;
  }, signal) => {
    const rawInput = request.plannedInput ?? ("inputAtoms" in request.input ? request.input.inputAtoms : undefined);
    const { executable } = request;
    const selected = executable?.wallet ?? request.planWallet;
    if (!rawInput || !selected) return readQuote(request, signal);
    const began = currentTime();
    try {
      const response = await fetch(executable ? "/api/trading/canary-review" : "/api/trading/investment-plan", {
        method: "POST", cache: "no-store", credentials: "same-origin", signal,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ assetId: request.asset.assetId, wallet: selected, direction: request.direction,
          inputAtoms: rawInput, ...(executable ? { key: executable.key } : {}),
          ...(request.slippage?.mode === "custom" ? { slippage: request.slippage } : {}) }),
      });
      if (response.status === 401) return { issue: "sessionExpired" as const };
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        const diagnostic = readCanaryReviewDiagnostic(body?.diagnostic);
        if (executable && diagnostic?.code === "review_expired" && body?.recovery?.newReviewKey === true) {
          executable.key = crypto.randomUUID();
        }
        return { issue: response.status === 429 ? "rateLimited" as const :
          diagnostic?.code === "sale_native_funds_required" ? "nativeFundsRequired" as const :
          diagnostic?.code === "invalid_order_input" || diagnostic?.code === "policy_buy_amount" ? "invalidAmount" as const :
          diagnostic?.code === "insufficient_balance" ? request.direction === "buy" ? "insufficientFunds" as const : "insufficientQuantity" as const :
          diagnostic?.code === "review_expired" ? "expired" as const : "orderUnavailable" as const,
          retryAfterMs: typeof body?.recovery?.retryAfterMs === "number" ? body.recovery.retryAfterMs :
            executable && !diagnostic && [502, 503, 504].includes(response.status) ? 450 : undefined,
          diagnostic };
      }
      const body = await response.json();
      if (!body.terms) {
        // Keep the primary attempt's diagnostic when the ticket has no plan;
        // the sanitized attempt list itself stays in the HTTP envelope.
        const attempts = Array.isArray(body.attempts) ? body.attempts : [];
        const primary = readCanaryReviewDiagnostic(body.diagnostic) ??
          readCanaryReviewDiagnostic(attempts.findLast((attempt: { diagnostic?: unknown }) => attempt?.diagnostic)?.diagnostic);
        return {
          issue: body.reason === "sell-requires-existing-funds" ? "nativeFundsRequired" as const :
            body.reason === "insufficient-balance" ? request.direction === "buy" ? "insufficientFunds" as const : "insufficientQuantity" as const :
            body.reason === "invalid-budget" ? "invalidAmount" as const :
            body.reason === "rate-limited" ? "rateLimited" as const : "orderUnavailable" as const,
          retryAfterMs: typeof body.retryAfterMs === "number" ? Number(body.retryAfterMs) : undefined,
          diagnostic: primary,
        };
      }
      const quote = reviewedQuote(executable ? body : { ...body, presentation: body.terms, requestInputAtoms: rawInput },
        request.asset.assetId, request.direction, began);
      if (executable) {
        if (typeof body.slippageBps === "number") quote.slippageBps = body.slippageBps;
        if (typeof body.priceImpactPercent === "number" && Number.isFinite(body.priceImpactPercent)) {
          quote.priceImpactBps = Math.ceil(Math.abs(body.priceImpactPercent) * 100);
          quote.priceImpactFavorable = body.priceImpactPercent > 0;
        }
      }
      if (!freshInvestmentQuote(quote, currentTime())) {
        if (executable) executable.key = crypto.randomUUID();
        return { issue: "expired" as const, retryAfterMs: 250 };
      }
      return { quote };
    } catch {
      return { issue: "orderUnavailable" as const, retryAfterMs: 450 };
    }
  }));
  const refreshedExpiry = useRef(false);
  const executableTarget = useRef<{ request: PreviewRequest; previous: ReviewedQuote; requiresBalance: boolean } | null>(null);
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
      const deadlines = [displayed?.quoteUntil, displayed?.mintUntil, displayed?.costs?.alternative?.expiresAt, currentEvidence?.validUntil,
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
  }, [reviewing, headingId, inputId, dismissedId]);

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

  async function requestPrice(request: PreviewRequest, previous?: ReviewedQuote, requiresBalance = Boolean(shortcut),
    slippageOverride?: SlippageSetting) {
    if (document.hidden) return;
    const activeSlippage = slippageOverride ?? slippage;
    setPending(true);
    setIssue(undefined);
    setDiagnostic(undefined);
    const sellMint = verifiedSell?.mintEvidence;
    const plannedInput = "inputAtoms" in request.input ? request.input.inputAtoms : sellMint
      ? rawInvestmentQuantity(request.input.inputQuantity, sellMint, currentTime()) : undefined;
    const executable = previous && confirmationAvailable && wallet ? { wallet, key: crypto.randomUUID() } : undefined;
    if (executable && previous) executableTarget.current = { request, previous, requiresBalance };
    const result = await requests.run({ ...request, plannedInput, planWallet: planningAvailable ? wallet ?? undefined : undefined,
      executable, slippage: activeSlippage }, true);
    if (!result) return;
    setPending(false);
    const time = currentTime();
    setNow(time);
    if ("issue" in result) {
      setIssue(result.issue);
      if ("diagnostic" in result) setDiagnostic(result.diagnostic);
      if (result.issue === "sessionExpired") {
        executableTarget.current = null;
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
    executableTarget.current = null;
    setPreview(quote);
    setOperation(current => current && ["prepared", "signing", "pending"].includes(current.state) ? current : undefined);
    setReview(quote);
    setUpdated(investmentTermsChanged(previous, quote) ||
      (JSON.stringify({ ...previous.costs, alternative: undefined }) !==
        JSON.stringify({ ...quote.costs, alternative: undefined })));
  }

  const slippagePercent = (bps: number) => number(bps / 10_000, {
    style: "percent", minimumFractionDigits: 0, maximumFractionDigits: 2,
  });
  const slippageText = (quote: ReviewedQuote) => {
    // The selected mode is durable consent, not something the provider response
    // can erase (for example when a fixed-output RFQ reports zero effective
    // slippage). Jupiter's effective value is shown separately when it differs.
    const requested = quote.requestedSlippageBps ?? (slippage.mode === "custom" ? slippage.bps : undefined);
    return requested === undefined
      ? quote.slippageBps === undefined ? t("investment.slippageAuto")
        : `${t("investment.slippageAuto")} (${t("investment.slippageEffective")} ${slippagePercent(quote.slippageBps)})`
      : quote.slippageBps === undefined || quote.slippageBps === requested ? slippagePercent(requested)
      : `${slippagePercent(requested)} (${t("investment.slippageEffective")} ${slippagePercent(quote.slippageBps)})`;
  };
  const priceImpactText = (quote: ReviewedQuote) => quote.priceImpactBps === undefined ? undefined
    : (() => { const signed = signedPriceImpactBps(quote.priceImpactBps, quote.priceImpactFavorable);
      return `${signed > 0 ? "+" : ""}${slippagePercent(signed)}`; })();

  function applySlippage(next: SlippageSetting) {
    if (next.mode === slippage.mode && (next.mode === "auto" || next.bps === (slippage.mode === "custom" ? slippage.bps : -1))) return;
    const exact = review?.requestInputAtoms ?? review?.inputAtoms;
    const direction = side;
    requests.cancel();
    clearTimeout(timer.current);
    executableTarget.current = null;
    refreshedExpiry.current = false;
    setSlippage(next);
    setPreview(undefined);
    setReview(undefined);
    setUpdated(false);
    setIssue(undefined);
    setDiagnostic(undefined);
    setPending(false);
    setNow(currentTime());
    const request = exact
      ? { asset, direction, input: { inputAtoms: exact } }
      : buildRequest(amount, direction, shortcut);
    if (request && !document.hidden) {
      setPending(true);
      timer.current = setTimeout(() => { void requestPrice(request, undefined, false, next); }, debounceMs);
    }
  }

  function edit(text: string, direction: TradeSide, portion?: { percent: Percentage; atoms: string }) {
    clearTimeout(timer.current);
    requests.cancel();
    executableTarget.current = null;
    refreshedExpiry.current = false;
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
      if (review.execution?.kind === "investment") {
        void reviewAfterFunding(operation?.fundingId, "continue");
        return;
      }
      if (shortcut && !buildRequest(amount, side, shortcut)) {
        setIssue("balanceExpired");
        return;
      }
      void requestPrice({ asset, direction: side, input: { inputAtoms: review.requestInputAtoms ?? review.inputAtoms } }, review);
      return;
    }
    if (executableTarget.current) {
      const { request, previous, requiresBalance } = executableTarget.current;
      void requestPrice(request, previous, requiresBalance);
      return;
    }
    const request = buildRequest(amount, side, shortcut);
    if (request) void requestPrice(request);
  }

  const refreshIndicativeExpiry = useEffectEvent(() => {
    if (!displayed || displayed.approval || review && confirmationAvailable || pending || issue ||
        document.hidden || refreshedExpiry.current || freshInvestmentQuote(displayed, now)) return;
    const request = buildRequest(amount, side, shortcut);
    if (!request) return;
    refreshedExpiry.current = true;
    const exact = review ? { ...request, input: { inputAtoms: review.requestInputAtoms ?? review.inputAtoms } } : request;
    void requestPrice(exact, review);
  });

  useEffect(() => {
    if (!displayed || pending || issue || freshInvestmentQuote(displayed, now)) return;
    const timeout = setTimeout(() => refreshIndicativeExpiry(), 0);
    return () => clearTimeout(timeout);
  }, [displayed, now, pending, issue]);

  function openReview() {
    const request = buildRequest(amount, side, shortcut);
    if (!request || !preview) return;
    if (!freshInvestmentQuote(preview, currentTime())) {
      setNow(currentTime());
      return;
    }
    if (preview.costs && !confirmationAvailable) {
      focusNext.current = "review";
      setReview(preview);
      return;
    }
    void requestPrice(preview.requestInputAtoms ? { ...request, input: { inputAtoms: preview.requestInputAtoms } } : exactInputRequest(request, preview), preview);
  }

  async function dispatch(id: string, approval?: ReviewedQuote["approval"]) {
    if (confirming.current || !authenticated || !user || !wallet || !mounted.current) return;
    const connected = wallets.find(entry => entry.address === wallet);
    if (!connected) {
      activeFundingId.current = null;
      setSigningIssue("signingUnavailable");
      console.warn("investment_signing_failed", { stage: "wallet", reason: "wallet_unavailable" });
      return;
    }
    confirming.current = true;
    const attempt = new AbortController();
    signingAttempt.current = attempt;
    setSigningIssue(undefined);
    setSigningInProgress(true);
    let stage: "approval" | "packet" | "validation" | "requesting" | "signature" | "submission" = "approval";
    const params = { operationId: id };
    try {
      if (approval) {
        const result = await canaryAction(wallet, "approve", approval, attempt.signal);
        if (result.status !== "prepared") throw new Error("investment-already-started");
      }
      attempt.signal.throwIfAborted();
      stage = "packet";
      const packet = await canaryAction(wallet, "sign", params, attempt.signal);
      if (!Number.isFinite(packet.expiresAt) || currentTime() >= packet.expiresAt ||
          approval?.messageCommitment && packet.messageCommitment !== approval.messageCommitment) {
        throw new Error("expired-or-changed-canary-packet");
      }
      const chain = "solana:mainnet";
      stage = "validation";
      const signed = await signApprovedPrivyTransaction({
        authenticatedUserId: user.id, verifiedAssociatedAddresses: [wallet], selectedAddress: wallet,
        wallet: privySigningWallet(connected, signTransaction, {
          embedded: user.linkedAccounts.some(account => account.type === "wallet" && account.chainType === "solana" &&
            account.walletClientType === "privy" && account.address === wallet),
          timeoutMs: 45_000, expiresAt: packet.expiresAt, signal: attempt.signal,
        }),
        chain, encodedTransaction: packet.transaction, expected: { ...packet.expected,
          ...(packet.lookupTables ? { lookupTables: new Map(packet.lookupTables) } : {}) },
        approval: { userId: user.id, wallet, chain, messageCommitment: packet.messageCommitment },
        onStage: value => { stage = value; },
      });
      attempt.signal.throwIfAborted();
      if (currentTime() >= packet.expiresAt) throw new PrivySigningFailure("timeout");
      stage = "submission";
      const summary = review && { direction: review.direction, input: review.input, output: review.output };
      setReview(undefined);
      setOperation({ id, state: "pending", observedAt: currentTime(), summary });
      await canaryAction(wallet, "submit", { ...params, signedTransaction: btoa(String.fromCharCode(...signed)) }, attempt.signal);
    } catch (error) {
      activeFundingId.current = null;
      const reason = attempt.signal.aborted ? "unmounted" : error instanceof PrivySigningFailure ? error.reason :
        error instanceof DOMException && error.name === "TimeoutError" ? "timeout" : "failed";
      console.warn("investment_signing_failed", { stage, reason });
      if (mounted.current && !attempt.signal.aborted) {
        setReview(undefined);
        if (stage !== "submission") {
          setOperation(undefined);
          setSigningIssue(reason === "cancelled" ? "signingCancelled" : reason === "timeout" ? "signingTimedOut" : "signingUnavailable");
        }
      }
    } finally {
      signingAttempt.current = null;
      confirming.current = false;
      if (mounted.current) setSigningInProgress(false);
    }
  }

  function confirm() {
    if (!statusReady || confirming.current || operation?.state === "pending" || !review?.approval || !freshInvestmentQuote(review, currentTime())) return;
    activeFundingId.current = review.authorizationDeadline === undefined ? null : review.approval.operationId;
    void dispatch(review.approval.operationId, review.approval);
  }

  async function reviewAfterFunding(fundingId = operation?.fundingId, action = "continue-authorized") {
    if (!wallet || !fundingId || pending || confirming.current) return;
    setPending(true);
    setIssue(undefined);
    try {
      if (action === "decline") {
        await canaryAction(wallet, "decline", { operationId: fundingId });
        setReview(undefined);
        setOperation({ id: fundingId, state: "finalized", stage: "partial-completion", fundingId, declined: true });
      } else {
        const began = currentTime();
        const next = await canaryAction(wallet, action, { operationId: fundingId, key: crypto.randomUUID() });
        if (!mounted.current) return;
        if (next.continuationApproved) {
          await dispatch(next.operationId);
          return;
        }
        setSide("buy");
        setShortcut(undefined);
        setReview(reviewedQuote(next, asset.assetId, "buy", began));
        setUpdated(true);
        setNow(currentTime());
        focusNext.current = "review";
      }
    } catch {
      setIssue("orderUnavailable");
    } finally {
      setPending(false);
    }
  }

  const continueActiveFlow = useEffectEvent((fundingId: string) => {
    if (activeFundingId.current === fundingId) {
      activeFundingId.current = null;
      void reviewAfterFunding(fundingId, "continue-authorized");
    }
  });
  const finish = useEffectEvent((id: string, result: {
    status: IntentStatus; stage?: ExecutionStage; settlement?: Operation["settlement"]; wasPending?: boolean; submittedAt?: number; settledAt?: number;
  }, tracked: boolean) => {
    if (result.status !== "finalized" || !(tracked || result.wasPending)) return;
    const settledAt = result.settledAt ?? result.submittedAt;
    if (typeof settledAt === "number") void refreshAfterSettlement(queryClient, id, settledAt);
    void queryClient.invalidateQueries({ queryKey: ["private", "investment-balances"] });
    if (!user || !result.settlement || !completesActiveInvestment(result, tracked)) return;
    const key = completionKey(user.id, id);
    let storage: Storage | undefined;
    try { storage = localStorage; } catch { /* Storage can be unavailable. */ }
    if (!claimCompletion(key, storage)) return;
    clearTimeout(timer.current);
    requests.cancel();
    executableTarget.current = null;
    setPending(false);
    setIssue(undefined);
    setDiagnostic(undefined);
    setReview(undefined);
    setAmount("");
    setPreview(undefined);
    setShortcut(undefined);
    setPercent(undefined);
    setCompletion({ key, settlement: result.settlement });
  });
  const operationId = operation?.id;
  const operationState = operation?.state;
  const operationStage = operation?.stage;
  const operationUncertain = operation?.uncertain;
  const operationCanResume = operation?.canResumeSigning;
  const operationObservedAt = operation?.observedAt;
  useEffect(() => {
    // Recovery reads use the verified server session even while the wallet SDK is initializing.
    if (!canary || (operationState && !["prepared", "signing", "pending"].includes(operationState))) return;
    const controller = new AbortController();
    let timeout: ReturnType<typeof setTimeout>;
    let checking = false;
    let finished = false;
    async function check() {
      if (checking || finished || controller.signal.aborted) return;
      checking = true;
      clearTimeout(timeout);
      let repeat = true;
      try {
        const result = operationId
          ? await canaryAction(wallet, "status", { operationId }, controller.signal)
          : await canaryAction(wallet, "current", {}, controller.signal);
        if (controller.signal.aborted) return;
        const id = operationId ?? result.operationId;
        let dismissed = dismissedId;
        try { dismissed ??= sessionStorage.getItem(dismissalKey) ?? undefined; } catch { /* Storage may be disabled. */ }
        if (id && id === dismissed) setDismissedId(dismissed);
        setStatusReady(true);
        repeat = Boolean(id && id !== dismissed && ["prepared", "signing", "pending"].includes(result.status));
        if (id && id !== dismissed && (result.status !== operationState || result.stage !== operationStage || result.uncertain !== operationUncertain ||
            result.canResumeSigning !== operationCanResume) && !confirming.current) {
          setOperation({ id, state: result.status, stage: result.stage, fundingId: result.fundingId,
            expiredUnsubmitted: result.expiredUnsubmitted, uncertain: result.uncertain, declined: result.declined,
            canResumeSigning: result.canResumeSigning, settlement: result.settlement, summary: result.summary,
            submittedAt: result.submittedAt, observedAt: operationObservedAt ?? currentTime() });
          if (result.stage === "funding-finalized") continueActiveFlow(result.fundingId);
          const tracked = Boolean(operationId);
          finish(id, result, tracked);
          // `current` can return an older finalized investment; only the operation
          // this ticket is tracking may close the review the Owner is editing.
          if (tracked && result.status === "finalized" && result.stage === "investment-finalized") setReview(undefined);
        }
      } catch {
        // Keep the latest durable state visible during intermittent failures.
      } finally {
        checking = false;
        finished = !repeat;
        if (!controller.signal.aborted && repeat && document.visibilityState === "visible") timeout = setTimeout(check, 8_000);
      }
    }
    const resume = () => { if (document.visibilityState === "visible") void check(); };
    timeout = setTimeout(check, operationId ? 1000 : 0);
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("online", resume);
    return () => {
      controller.abort();
      clearTimeout(timeout);
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("online", resume);
    };
  }, [canary, wallet, operationId, operationState, operationStage, operationUncertain, operationCanResume,
    operationObservedAt, dismissedId, dismissalKey, queryClient, signingIssue]);
  const operationTitle = operation && (operation.declined ? t("investment.purchaseDeclined") :
    operation.state === "failed" && operation.fundingId && operation.stage === "partial-completion"
      ? t("investment.purchaseFailedAfterPreparation") : operation.uncertain ? t("investment.checkingSubmission") : operation.stage ? t(`investment.execution.${operation.stage}`) :
    t(investmentOperationState(operation.state).title));
  const canDecline = operation?.stage === "funding-finalized" ||
    operation?.stage === "partial-completion" && operation.expiredUnsubmitted;
  const canContinue = confirmationAvailable && canDecline;
  const signingStatus = signingIssue && <p className="ds-ticket__message" role="status">{t(`investment.${signingIssue}`)}</p>;
  const fundingActions = canDecline || operation?.canResumeSigning ? <>
    {!review && (canContinue || operation?.canResumeSigning) && <Button variant="secondary" size="sm" loading={pending || signingInProgress} onClick={() => {
      if (operation?.canResumeSigning && operation.id) {
        activeFundingId.current = operation.stage === "funding-authorization" ? operation.id : null;
        void dispatch(operation.id);
      } else void reviewAfterFunding();
    }}>{t("investment.resume")}</Button>}
    {canDecline && <Button variant="secondary" size="sm" disabled={pending || signingInProgress}
      onClick={() => void reviewAfterFunding(operation?.fundingId, "decline")}>{t("investment.declinePurchase")}</Button>}
  </> : null;

  function back() {
    requests.cancel();
    executableTarget.current = null;
    setPending(false);
    setIssue(undefined);
    setDiagnostic(undefined);
    setReview(undefined);
    setUpdated(false);
    setNow(currentTime());
    focusNext.current = "input";
  }

  const diagnosticDetails = canary && planningAvailable && wallet && diagnostic && (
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
  const statusIssue = pending ? undefined : issue ??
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

  const began = operation?.submittedAt ?? operation?.observedAt;
  useEffect(() => {
    if (operation?.state !== "pending" || began === undefined) return;
    const timeout = setTimeout(() => setNow(currentTime()), Math.max(0, began + extendedProcessingMs - currentTime()));
    return () => clearTimeout(timeout);
  }, [operation?.state, began]);

  if (review && !signingInProgress && operation?.state !== "pending") {
    const seconds = Math.max(1, Math.ceil((Math.min(review.quoteUntil, review.mintUntil) - now) / 1000));
    const fees = t("investment.feesUnconfirmed");
    const plan = review.costs;
    const fundingReview = plan?.preparation != null;
    const label = t(buying ? "investment.confirmBuy" : "investment.confirmSell");
    const busy = operation?.id !== review.approval?.operationId && operation && ["prepared", "signing"].includes(operation.state);
    const estimatedCost = (value: string | null) => value === null ? t("investment.costUnknown") :
      "≈ " + decimal(value, { minimumFractionDigits: 2, maximumFractionDigits: Number(value) >= 0.01 ? 2 : 6 }) + " USDC";
    const disclosure = plan && <>
      {fundingReview && <p>{t("investment.prepareExplanation")}</p>}
      {fundingReview && <p>{t(review.approval ? "investment.twoTransactionConsent" : "investment.twoTransactionPlan")}</p>}
      {fundingReview && review.authorizationDeadline && <p>{t("investment.authorizedUntil")} {
        date(review.authorizationDeadline, { dateStyle: "short", timeStyle: "medium" })
      } UTC</p>}
      {!fundingReview && !plan.sponsored && <p className="ds-ticket__message ds-ticket__costNote">{t("investment.existingNetworkBalance")}</p>}
      {!plan.sponsored && plan.alternative && now < plan.alternative.expiresAt && live &&
        <p>{t("investment.sponsoredAt")} {format(plan.alternative.amount, true)}, {t("investment.sponsoredCovered")}</p>}
      <details>
        <summary>{t("investment.costDetails")}</summary>
        <p>{t("investment.embeddedFee")} {decimal(plan.tradingRate, { style: "percent", maximumFractionDigits: 2 })}. {
          t("investment.embeddedInQuote")}</p>
        {plan.fundingTradingRate !== null && <p>{t("investment.preparationTradingFee")} {
          decimal(plan.fundingTradingRate, { style: "percent", maximumFractionDigits: 2 })}.</p>}
        {!plan.sponsored && <p>{t("investment.additionalNetworkFees")} {estimatedCost(plan.network)}</p>}
        {plan.setupRequired && <p>{t("investment.accountDeposit")} {plan.setup === "0" ? t("investment.covered") : estimatedCost(plan.setup)}</p>}
        {plan.setupRequired && <p className="ds-ticket__message ds-ticket__costNote">{t("investment.accountDepositOnce")}</p>}
        {plan.sponsored && <p>{t("investment.sponsorshipScope")}</p>}
        <p>{t("investment.costEstimateLimit")}</p>
      </details>
    </>;
    const planRows = plan ? [
      ...(plan.preparation === null ? [] : [
        { label: t("investment.amountInvested"), value: financial(format(plan.invested, true)) },
        { label: t("investment.balancePreparation"), value: financial(format(plan.preparation, true)) },
      ]),
      { label: t(fundingReview ? "investment.conditionalShares" : buying ? "investment.estimatedShares" : "investment.estimatedProceeds"),
        value: financial(format(review.output, !buying)) },
      { label: t(fundingReview ? "investment.conditionalMinimum" : buying ? "investment.verifiedMinimumShares" : "investment.verifiedMinimumProceeds"),
        value: financial(format(review.minimum, !buying)) },
      { label: t("investment.slippageRow"), value: financial(slippageText(review)) },
      { label: t("investment.priceImpactRow"), value: financial(priceImpactText(review)) },
      { label: t(plan.sponsored ? "investment.additionalFees" : "investment.additionalCosts"),
        value: financial(plan.sponsored ? t("investment.free") : estimatedCost(plan.additional)) },
      { label: t(fundingReview ? review.approval ? "investment.authorizedTotal" : "investment.budgetTotal" : buying ? "investment.usdcDebit" : "investment.expectedUsdcProceeds"),
        value: financial(format(plan.total, true)) },
    ] : null;
    const requested = !buying && !shortcut && parsed.kind === "valid" && "inputQuantity" in parsed.input &&
      parsed.input.inputQuantity !== review.input ? parsed.input.inputQuantity : undefined;
    // `current` can return an older finalized investment while a new review is
    // being prepared. Its stage title belongs to the historical order, not this
    // review, so keep it out of the new review while retaining active statuses.
    const showOperationTitle = operation && !(operation.state === "finalized" && operation.id !== review.approval?.operationId);
    return <InvestmentTicket {...shared} kind="review" title={t("investment.review")} headingId={headingId}
      back={{ label: t("investment.back"), run: back }} sideLabel={buyingLabel}
      primaryLabel={fundingReview ? t("investment.investmentBudget") : amountLabel}
      primary={formatAmount(fundingReview && plan ? plan.budget : review.input, buying)} denomination={denomination(buying)} rows={planRows ?? [
        ...(requested ? [{ label: t("investment.requestedQuantity"), value: financial(format(requested, false)) }] : []),
        ...estimatedRows,
        ...(review.minimum === "0" ? [] : [{ label: t(review.verifiedCosts
          ? buying ? "investment.verifiedMinimumShares" : "investment.verifiedMinimumProceeds"
          : buying ? "investment.minimumShares" : "investment.minimumProceeds"),
          value: financial(format(review.minimum, !buying)) }]),
        { label: t("investment.slippageRow"), value: financial(slippageText(review)) },
        { label: t("investment.priceImpactRow"), value: financial(priceImpactText(review)) },
        { label: t("investment.additionalFees"), value: review.verifiedCosts ? t("investment.free") : fees },
        { label: t(buying ? "investment.totalBuy" : "investment.totalSell"), value: review.verifiedCosts
          ? financial(format(review.verifiedCosts.total, true)) : t("investment.totalUnconfirmed") },
      ]}
      validity={<>
        {showOperationTitle && operationTitle && <p className="ds-ticket__message" role="status">{operationTitle}</p>}
        {signingStatus}
        {fundingActions}
        {!plan && live && !statusIssue && !pending && <p className="ds-ticket__message">{plural("investment.validFor", seconds)}</p>}
        {updated && live && !statusIssue && !pending && <p className="ds-ticket__message" role="status">{t("investment.updated")}</p>}
        {pending && <p className="ds-ticket__message" role="status">{t("investment.loading")}</p>}
        {statusIssue && <StateMessage kind={statusIssue === "expired" ? "stale" : "unavailable"}
          title={t(`investment.${statusIssue}`)}
          action={retry && <Button variant="secondary" size="sm" loading={pending} onClick={refresh}>{t("investment.refresh")}</Button>} />}
        {disclosure}
        {!plan && review.tradingRate && <details>
          <summary>{t("investment.costDetails")}</summary>
          <p>{decimal(review.tradingRate, { style: "percent", maximumFractionDigits: 2 })} {
            t(review.verifiedCosts ? "investment.verifiedFeeRate" : "investment.indicativeFeeRate")}</p>
        </details>}
        {diagnosticDetails}
      </>}
      instrumentNote={t("investment.instrumentNote")} notice={review.approval ? "" : t(review.verifiedCosts ? "investment.confirmationUnavailable" : "investment.tradingUnavailable")}
      confirm={label}
      confirmation={review.approval ? { label,
        run: () => void confirm(), disabled: (canary && !statusReady) || !live || Boolean(statusIssue) || pending || Boolean(busy) ||
          (operation?.id === review.approval.operationId && operation.state === "finalized") } : undefined} />;
  }

  const processing = signingInProgress || operation?.state === "pending";
  const checking = operation?.state === "pending" && (operation.stage === "recovery-required" ||
    (began !== undefined && now - began >= extendedProcessingMs));
  const summary = operation?.summary ?? (review && { input: review.input, output: review.output, direction: review.direction });
  const sale = summary?.direction === "sell";
  const statusRows = summary ? [
    { label: t(sale ? "investment.sellAmount" : "investment.buyAmount"), value: financial(format(summary.input, !sale)) },
    { label: t(sale ? "investment.estimatedProceeds" : "investment.estimatedShares"), value: financial(format(summary.output, sale)) },
  ] : undefined;

  if (processing || operation?.id && operation.id !== dismissedId && operation.stage !== "investment-finalized") {
    const id = operation?.id;
    const dismissible = id && !processing && !canDecline && !operation.canResumeSigning &&
      (operation.state === "expired" || operation.state === "failed" || operation.state === "finalized");
    const continues = operation?.fundingId && !processing &&
      ["funding-finalized", "partial-completion", "refreshed-investment-review"].includes(operation.stage ?? "");
    return <InvestmentTicket {...shared} kind="status" state={checking ? "checking" : processing ? "processing" : "notice"}
      title={t(checking ? "investment.checkingTitle" : processing ? "investment.orderProcessing"
        : operation?.state === "expired" ? "investment.expiredTitle" : operation?.state === "failed" ? "investment.failedTitle" : "investment.orderStatus")}
      description={checking ? t("investment.checkingDescription") : processing
        ? t(sale ? "investment.processingSale" : "investment.processingDescription")
        : operation?.expiredUnsubmitted ? t("investment.expiredUnsubmitted")
        : operation?.state === "signing" ? t("investment.signingAwaitingExpiry") : operationTitle}
      rows={processing ? statusRows : undefined}
      actions={<>
        {continues && <p className="ds-ticket__message">{t("investment.fundsRemain")}</p>}
        {signingStatus}
        {fundingActions}
        {issue && !processing && <StateMessage kind="unavailable" title={t(`investment.${issue}`)} />}
        {processing && !checking && <Button size="lg" fullWidth disabled>{t("investment.processingAction")}</Button>}
        {checking && <Link href="/portfolio"
          className="ds-button ds-button--primary ds-button--lg ds-button--full">{t("broker.portfolio.link")}</Link>}
        {dismissible && <Button size="md" variant="secondary" fullWidth onClick={() => {
          dismiss(id);
          back();
        }}>{t("investment.backToOrder")}</Button>}
      </>} />;
  }

  const insufficient = Boolean(balance && parsed.kind === "valid" && parsed.input.inputAtoms !== undefined &&
    BigInt(parsed.input.inputAtoms) > balance.available);
  const needsPrice = !live && (Boolean(shortcut) || parsed.kind === "valid") && !insufficient && retry;
  const message = canary && !statusReady ? t("investment.checkingTitle") : pending ? t("investment.loading") : statusIssue ? t(`investment.${statusIssue}`)
    : live ? t("investment.available")
    : parsed.kind !== "valid" ? t(buying ? "investment.enterAmount" : "investment.enterQuantity") : undefined;
  const planAtoms = !insufficient && buying && parsed.kind === "valid" ? shortcut ?? parsed.input.inputAtoms : undefined;
  const customBps = parseSlippagePercent(customSlippage);
  const slippageInvalid = slippage.mode === "custom" && customBps === undefined;
  const percentText = (bps: number) => (bps / 100).toFixed(bps % 100 === 0 ? 0 : bps % 10 === 0 ? 1 : 2);
  const slippageSummary = slippage.mode === "auto" ? t("investment.slippageAuto") : slippagePercent(slippage.bps);
  const settings = <details className="ds-order-settings">
    <summary className="ds-order-settings__summary">
      <span className="ds-order-settings__label"><Icon name="settings" size={16} />{t("investment.orderSettings")}</span>
      <span className="ds-order-settings__value">{slippageSummary}<Icon name="chevron-right" size={16} className="ds-order-settings__chevron" /></span>
    </summary>
    <div className="ds-order-settings__body">
      <p className="ds-order-settings__title">{t("investment.slippageTolerance")}</p>
      <CompactControlGroup label={t("investment.slippageTolerance")} layout="fullWidth">
        <CompactControl selected={slippage.mode === "auto"}
          onClick={() => { setSlippageTouched(false); applySlippage(automaticSlippage); }}>{t("investment.slippageAuto")}</CompactControl>
        <CompactControl selected={slippage.mode === "custom"} onClick={() => {
          const bps = customBps ?? 100;
          setCustomSlippage(percentText(bps));
          setSlippageTouched(false);
          applySlippage({ mode: "custom", bps });
        }}>{t("investment.slippageCustom")}</CompactControl>
      </CompactControlGroup>
      {slippage.mode === "auto"
        ? <p className="ds-ticket__message">{t("investment.slippageAutoHint")}</p>
        : <>
          <CompactControlGroup label={t("investment.slippagePresets")} layout="fullWidth">
            {slippageLimits.presetsBps.map(bps => <CompactControl key={bps} selected={slippage.bps === bps}
              onClick={() => { setCustomSlippage(percentText(bps)); setSlippageTouched(false); applySlippage({ mode: "custom", bps }); }}>
              {slippagePercent(bps)}
            </CompactControl>)}
          </CompactControlGroup>
          <Input id={`${inputId}-slippage`} label={t("investment.slippageEntryLabel")} trailing="%" hint={t("investment.slippageEntryHint")}
            value={customSlippage} inputMode="decimal" variant="filled" autoComplete="off" maxLength={5}
            onChange={event => {
              const text = event.target.value;
              setSlippageTouched(false);
              setCustomSlippage(text);
              const bps = parseSlippagePercent(text);
              if (bps !== undefined) applySlippage({ mode: "custom", bps });
            }} onBlur={() => setSlippageTouched(true)}
            error={slippageTouched && customBps === undefined ? t("investment.slippageInvalid") : undefined} />
        </>}
      {slippageWarningVisible(slippage) && <p className="ds-ticket__warning" role="alert">
        {t("investment.slippageHigherWarning")}
      </p>}
    </div>
  </details>;
  return <><InvestmentTicket {...shared} kind="edit" side={side} changeSide={direction => {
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
    status={<><p className="ds-ticket__message" role="status">{message}</p>{signingStatus}{diagnosticDetails}
      {canary && wallet && planningAvailable && buying &&
        <InvestmentPlanDiagnostics key={planAtoms ?? ""} wallet={wallet} inputAtoms={planAtoms} symbol={asset.symbol} />}
    </>}
    settings={settings}
    action={{ label: t(!pending && (needsPrice || (live && statusIssue && retry)) ? "investment.refresh" : "investment.review"),
      disabled: (canary && !statusReady) || (!live && !needsPrice) || (Boolean(statusIssue) && !retry) || slippageInvalid, loading: pending,
      run: statusIssue || !live ? refresh : openReview }}
  />
    {completion && <InvestmentCompletion settlement={completion.settlement} symbol={asset.symbol} reference={costPrices.data} returnFocusId={inputId} dismiss={() => {
      try { localStorage.setItem(completion.key, "1"); } catch { /* Storage can be unavailable. */ }
      setCompletion(undefined);
    }} />}
  </>;
}
