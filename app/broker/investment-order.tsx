"use client";
import { investmentHistoryKey } from "@/lib/data/investment-history.mts";

import Link from "next/link";
import { usePrivy } from "@privy-io/react-auth";
import { useSignTransaction, useWallets } from "@privy-io/react-auth/solana";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { privateJson } from "@/lib/data/queries.mts";
import type { InvestmentBalances } from "@/lib/portfolio/holdings.mts";
import { claimCompletion, completesActiveInvestment, completionKey } from "@/lib/transactions/investment-completion.mts";
import type { SettledCostReference } from "@/lib/transactions/settled-cost-reference.mts";
import type { ReferenceCostProvider } from "@/lib/market-data/reference-cost-provider";
import InvestmentCompletion from "./investment-completion";
import TransactionSignatureLink from "./transaction-signature-link";
import { useEffect, useEffectEvent, useId, useRef, useState, type ReactNode } from "react";
import { Button, CompactControl, CompactControlGroup, FinancialText, Icon, Input, InvestmentTicket, KeyValueList, StateMessage, type TradeSide } from "@/components/ui";
import { automaticSlippage, signedPriceImpactBps, slippageLimits, slippageWarningVisible, type SlippageSetting } from "@/lib/transactions/slippage-settings.mts";
import { reviewCost, reviewMinimum, reviewPrimary, reviewTotalRow } from "@/lib/transactions/investment-review.mts";
import { applySettlementToCache, refreshAfterSettlement } from "@/lib/data/portfolio.mts";
import { settlementPosition, type PortfolioSettlement } from "@/lib/portfolio/settlement.mts";
import { readCanaryReviewDiagnostic, type CanaryReviewDiagnostic } from "@/lib/transactions/canary-review-diagnostics.mts";
import { investmentUiToRawAtoms } from "@/lib/xstocks/mint-amounts.mts";
import type { InvestmentPresentation } from "@/lib/transactions/investment-presentation.mts";
import type { GeneralCanaryOrder } from "@/lib/transactions/mainnet-canary.mts";
import { type IntentStatus } from "@/lib/transactions/intent.mts";
import { PrivySigningFailure, privySigningWallet, signApprovedPrivyTransaction } from "@/lib/transactions/privy-signing.mts";
import type { SigningDiagnostic, SigningDiagnosticReason, SigningDiagnosticStage } from "@/lib/transactions/signing-diagnostics.mts";
import { getI18n } from "@/lib/i18n/index.mts";
import {
  createInvestmentQuoteReader, createLatestInvestmentRequest, exactInputRequest, freshInvestmentQuote,
  investmentBalance, investmentOperationState, investmentTermsChanged, parseInvestmentInput, percentages, type BalanceEvidence,
  type InvestmentQuote, type Percentage, type PreviewRequest, type QuoteIssue,
} from "@/lib/transactions/investment-preview.mts";
import { useWalletSession } from "./wallet-session";

const readQuote = createInvestmentQuoteReader();
const debounceMs = 500;
const extendedProcessingMs = 25_000;
const currentTime = () => Date.now();
function rawInvestmentQuantity(input: string, mint: NonNullable<BalanceEvidence["mintEvidence"]>, now: number) {
  try { return investmentUiToRawAtoms(input, mint, now); } catch { return undefined; }
}
function tokenAmount(atoms: unknown, decimals: number) {
  if (typeof atoms !== "string" && typeof atoms !== "number" ||
      !/^\d{1,40}$/u.test(String(atoms))) return undefined;
  const raw = BigInt(String(atoms));
  const unit = BigInt(10) ** BigInt(decimals);
  const fraction = (raw % unit).toString().padStart(decimals, "0").replace(/0+$/u, "");
  return (raw / unit).toString() + (fraction ? `.${fraction}` : "");
}
function solFee(lamports: unknown) {
  const sol = tokenAmount(lamports, 9);
  return sol === undefined ? undefined : `${sol} SOL`;
}

type ReviewedQuote = InvestmentQuote & {
  verifiedCosts?: { total: string };
  approval?: { operationId: string; commitment: string; messageCommitment?: string; managed?: boolean; approvalRequired?: boolean };
  requestInputAtoms?: string;
  costs?: InvestmentPresentation["costs"];
  requestedSlippageBps?: number;
  slippageBps?: number;
  priceImpactBps?: number;
  priceImpactFavorable?: boolean;
  providerEconomics?: Record<string, unknown> | null;
};

/** Percent text to exact basis points. 0.01% is one basis point. */
function parseSlippagePercent(text: string): number | undefined {
  if (!/^\d+(?:\.\d{0,2})?$/u.test(text)) return undefined;
  const [whole, fraction = ""] = text.split(".");
  const bps = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  return Number.isSafeInteger(bps) && bps >= slippageLimits.minimumBps && bps <= slippageLimits.maximumBps ? bps : undefined;
}

function reviewedQuote({ terms, presentedAt, canConfirm, operationId, commitment, messageCommitment, managed, approvalRequired, requestInputAtoms, presentation }: {
  terms: { inputAtoms: string; outputAtoms: string; minimumOutputAtoms: string; expiresAt: number; display: GeneralCanaryOrder["display"];
    requestedSlippageBps?: number | null; returnedSlippageBps?: number | null; priceImpactBps?: number; priceImpactFavorable?: boolean };
  presentedAt: number; canConfirm: boolean; operationId: string; commitment: string; messageCommitment?: string;
  managed?: boolean;
  approvalRequired?: boolean;
  requestInputAtoms?: string; presentation?: InvestmentPresentation;
}, assetId: string, direction: TradeSide, began: number): ReviewedQuote {
  const shown = presentation ?? terms;
  const { display } = shown;
  const providerExpiry = Number.isFinite(terms.expiresAt) ? terms.expiresAt : Number.MAX_SAFE_INTEGER;
  const deadline = Math.min(providerExpiry, began + providerExpiry - presentedAt);
  const requestedSlippageBps = typeof shown.requestedSlippageBps === "number" ? shown.requestedSlippageBps : undefined;
  const slippageBps = typeof shown.returnedSlippageBps === "number" ? shown.returnedSlippageBps : undefined;
  const priceImpactBps = typeof shown.priceImpactBps === "number" ? shown.priceImpactBps : undefined;
  return { assetId, direction, inputAtoms: terms.inputAtoms, outputAtoms: shown.outputAtoms,
    minimumAtoms: shown.minimumOutputAtoms, input: display.input, output: display.output, minimum: display.minimum,
    price: display.orderPrice, tradingRate: display.tradingRate, presentedAt, quoteUntil: deadline, mintUntil: deadline,
    ...(canConfirm ? { approval: { operationId, commitment, messageCommitment, ...(managed ? { managed: true } : {}), ...(approvalRequired === true ? { approvalRequired: true } : {}) } } : {}), requestInputAtoms, costs: presentation?.costs,
    ...(requestedSlippageBps === undefined ? {} : { requestedSlippageBps }),
    ...(slippageBps === undefined ? {} : { slippageBps }),
    ...(priceImpactBps === undefined ? {} : { priceImpactBps, priceImpactFavorable: shown.priceImpactFavorable === true }),
    ...(display.additionalFees === "0" && typeof display.totalSettlement === "string" ?
      { verifiedCosts: { total: display.totalSettlement } } : {}) };
}

type OrderAmounts = { input: string; output: string; direction: TradeSide };
type OperationSummary = { input: string; output?: string; direction: TradeSide };
type Operation = {
  id?: string; state: IntentStatus | "unavailable"; stage?: ExecutionStage; fundingId?: string;
  messageMismatch?: boolean;
  executionMode?: "managed" | "build";
  expiredUnsubmitted?: boolean; canResumeSigning?: boolean; uncertain?: boolean; declined?: boolean;
  commitment?: string; messageCommitment?: string; providerStatus?: string; providerMessage?: string; providerResult?: Record<string, unknown>;
  settlement?: OrderAmounts & { additional: string | null; sponsored: boolean; scaled: boolean; nativeCosts?: string };
  summary?: OperationSummary;
  submittedAt?: number;
  observedAt?: number;
};
type ExecutionStage = "reviewing-terms" | "funding-authorization" | "funding-pending" | "funding-finalized" |
  "refreshed-investment-review" | "investment-pending" | "investment-finalized" | "partial-completion" | "recovery-required";

class CanaryOperationError extends Error {
  readonly reason?: SigningDiagnosticReason;
  constructor(message: string, reason?: SigningDiagnosticReason) {
    super(message);
    this.reason = reason;
  }
}

async function canaryAction(wallet: string | null, action: string, input: object = {}, signal?: AbortSignal) {
  // Submission includes server-side validation and Jupiter's 30-second execute wait.
  const timeout = AbortSignal.timeout(action === "submit" ? 60_000 : 30_000);
  const response = await fetch("/api/trading/canary-operation", {
    method: "POST", credentials: "same-origin", cache: "no-store",
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    headers: { "content-type": "application/json" }, body: JSON.stringify({ wallet, action, ...input }),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new CanaryOperationError(typeof body?.message === "string" ? body.message : "canary-operation-unavailable",
      typeof body?.reason === "string" ? body.reason as SigningDiagnosticReason : undefined);
  }
  return response.json();
}

function reportSigningDiagnostic(wallet: string, operationId: string, diagnostic: SigningDiagnostic) {
  void fetch("/api/trading/canary-operation", {
    method: "POST", credentials: "same-origin", cache: "no-store", keepalive: true,
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ wallet, operationId, action: "signing-diagnostic", ...diagnostic }),
  }).catch(() => undefined);
}

type Props = {
  asset: PreviewRequest["asset"] & { symbol: string; name: string };
  referencePriceUsd?: string | number | null;
  referenceCostProvider: ReferenceCostProvider;
  logo: ReactNode;
  balanceEvidence?: BalanceEvidence;
  developmentTrading?: boolean;
};

export default function InvestmentOrder(props: Props) {
  const session = useWalletSession();
  const selectedWallet = session?.selected?.address ?? null;
  const canary = process.env.NEXT_PUBLIC_DEBRO_CANARY === "true" || props.developmentTrading === true;
  const balancesQuery = useQuery({
    queryKey: ["private", "investment-balances", selectedWallet, props.asset.assetId],
    queryFn: ({ signal }): Promise<InvestmentBalances> => privateJson(`/api/trading/canary-balance?${new URLSearchParams({ wallet: selectedWallet ?? "", assetId: props.asset.assetId })}`, signal),
    enabled: canary && !!selectedWallet,
    staleTime: 15_000, retry: false, refetchOnWindowFocus: true, refetchOnReconnect: true,
  });
  // Entering the ticket after idle must not leave an expired balance on screen:
  // the existing verified balance endpoint is re-read once per mount/wallet,
  // while the ticket continues to refuse any stale evidence for an order.
  const balanceChecked = useRef(false);
  const balanceData = balancesQuery.data, balanceFetching = balancesQuery.isFetching, refetchBalance = balancesQuery.refetch;
  useEffect(() => {
    if (!canary || balanceChecked.current || !selectedWallet || balanceFetching) return;
    balanceChecked.current = true;
    const now = Date.now(), data = balanceData;
    const expired = !data || [data.buy.validUntil, data.sell.validUntil, data.sell.mintEvidence?.validUntil]
      .some(until => until !== undefined && until <= now);
    if (expired) void refetchBalance();
  }, [canary, selectedWallet, balanceData, balanceFetching, refetchBalance]);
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
    confirmationAvailable={canaryBalances?.confirmationAvailable === true}
    balanceRefreshing={balancesQuery.isFetching} refreshBalance={() => { void balancesQuery.refetch(); }} />;
}

function Order({ asset, logo, wallet, balanceEvidence, referencePriceUsd, referenceCostProvider, developmentTrading, verifiedBuy, verifiedSell, planningAvailable, confirmationAvailable, balanceRefreshing, refreshBalance }: Props & {
  wallet: string | null; verifiedBuy?: BalanceEvidence; verifiedSell?: BalanceEvidence; planningAvailable: boolean; confirmationAvailable: boolean;
  balanceRefreshing: boolean; refreshBalance: () => void;
}) {
  const { t, decimal, plural, number } = getI18n();
  const { user, authenticated } = usePrivy();
  const { wallets } = useWallets();
  const { signTransaction } = useSignTransaction();
  const queryClient = useQueryClient();
  const [operation, setOperation] = useState<Operation>();
  const [completion, setCompletion] = useState<{ key: string; settlement: NonNullable<Operation["settlement"]>; signature?: unknown }>();
  const costPrices = useQuery({ queryKey: ["private", "settled-cost-reference", referenceCostProvider],
    queryFn: ({ signal }): Promise<SettledCostReference> => privateJson("/api/trading/reference-costs", signal),
    enabled: completion?.settlement.nativeCosts !== undefined && completion.settlement.nativeCosts !== "0",
    staleTime: 60_000, retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false });
  const [dismissedId, setDismissedId] = useState<string>();
  const [statusReady, setStatusReady] = useState(false);
  const dismissalKey = `debro:investment:dismissed:${asset.assetId}:${user?.id ?? ""}:${wallet ?? ""}`;
  function clearUnsubmitted(id: string) {
    setOperation(current => current?.id === id && current.state === "prepared" &&
      !current.uncertain && current.submittedAt === undefined &&
      (current.providerStatus === "approved" || current.messageMismatch && !current.providerStatus)
      ? undefined : current);
  }
  async function dismiss(id: string) {
    if (wallet && operation?.id === id && operation.providerStatus === "approved") {
      // Never locally hide a competing submission if the server refuses dismissal.
      try {
        await canaryAction(wallet, "dismiss", { operationId: id });
        // Clear only the retired approval. Never suppress polling for a newer submission.
        clearUnsubmitted(id);
        setSigningIssue(undefined);
        setProviderMessage(undefined);
        return;
      } catch {
        setOperation(current => current?.id === id ? { ...current, providerMessage: t("investment.dismissFailed") } : current);
        return;
      }
    }
    try { sessionStorage.setItem(dismissalKey, id); } catch { /* Private browsing can disable storage. */ }
    setDismissedId(id);
    setSigningIssue(undefined);
    setProviderMessage(undefined);
  }
  const confirming = useRef(false);
  const signingAttempt = useRef<AbortController | null>(null);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; signingAttempt.current?.abort(); };
  }, [authenticated, user?.id]);
  const [signingInProgress, setSigningInProgress] = useState(false);
  const [signingIssue, setSigningIssue] = useState<"signingCancelled" | "signingTimedOut" | "signingUnavailable">();
  const canary = process.env.NEXT_PUBLIC_DEBRO_CANARY === "true" || Boolean(verifiedBuy);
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
  const [providerMessage, setProviderMessage] = useState<string>();
  const [retryAt, setRetryAt] = useState<number>();
  const [pending, setPending] = useState(false);
  const [now, setNow] = useState(currentTime);
  const [requests] = useState(() => createLatestInvestmentRequest(async (request: PreviewRequest & {
    executable?: { wallet: string; key: string }; plannedInput?: string; slippage?: SlippageSetting;
  }, signal) => {
    const rawInput = request.plannedInput ?? ("inputAtoms" in request.input ? request.input.inputAtoms : undefined);
    const { executable } = request;
    if (!executable) return readQuote(request, signal);
    const selected = executable.wallet;
    if (!rawInput || !selected) return { issue: "balanceExpired" as const };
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
        if (executable && body?.recovery?.newReviewKey === true) {
          executable.key = crypto.randomUUID();
        }
        return { issue: response.status === 429 ? "rateLimited" as const :
          diagnostic?.code === "native_funds_required" ? "nativeFundsRequired" as const :
          diagnostic?.code === "invalid_order_input" ? "invalidAmount" as const :
          diagnostic?.code === "insufficient_balance" ? request.direction === "buy" ? "insufficientFunds" as const : "insufficientQuantity" as const :
          diagnostic?.code === "review_expired" ? "expired" as const : "orderUnavailable" as const,
          retryAfterMs: typeof body?.recovery?.retryAfterMs === "number" ? body.recovery.retryAfterMs :
            executable && !diagnostic && [502, 503, 504].includes(response.status) ? 450 : undefined,
          diagnostic,
          ...(typeof body?.message === "string" ? { message: body.message } : {}) };
      }
      const body = await response.json();
      if (!body.terms) {
        // Keep the primary attempt's diagnostic when the ticket has no plan;
        // the sanitized attempt list itself stays in the HTTP envelope.
        const attempts = Array.isArray(body.attempts) ? body.attempts : [];
        const primary = readCanaryReviewDiagnostic(body.diagnostic) ??
          readCanaryReviewDiagnostic(attempts.findLast((attempt: { diagnostic?: unknown }) => attempt?.diagnostic)?.diagnostic);
        return {
          issue: body.reason === "native-funds-required" ? "nativeFundsRequired" as const :
            body.reason === "insufficient-balance" ? request.direction === "buy" ? "insufficientFunds" as const : "insufficientQuantity" as const :
            body.reason === "invalid-budget" ? "invalidAmount" as const :
            body.reason === "rate-limited" ? "rateLimited" as const : "orderUnavailable" as const,
          retryAfterMs: typeof body.retryAfterMs === "number" ? Number(body.retryAfterMs) : undefined,
          diagnostic: primary,
        };
      }
      const quote = reviewedQuote(executable
        ? { ...body, ...(body.managed === true ? { managed: true } : {}) }
        : { ...body, presentation: body.terms, requestInputAtoms: rawInput },
        request.asset.assetId, request.direction, began);
      if (executable) {
        quote.providerEconomics = body.providerEconomics ?? null;
        if (typeof body.requestedSlippageBps === "number") quote.requestedSlippageBps = body.requestedSlippageBps;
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
  const executableTarget = useRef<{ request: PreviewRequest; previous?: ReviewedQuote; requiresBalance: boolean; key: string; quantity?: string } | null>(null);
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
    if (retryAt === undefined || now >= retryAt) return;
    const timer = setTimeout(() => setNow(currentTime()), Math.min(1000, retryAt - now));
    return () => clearTimeout(timer);
  }, [retryAt, now]);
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
    slippageOverride?: SlippageSetting, direct = false, retryKey?: string) {
    if (document.hidden) return;
    const activeSlippage = slippageOverride ?? slippage;
    setPending(true);
    setIssue(undefined);
    setProviderMessage(undefined);
    setRetryAt(undefined);
    setDiagnostic(undefined);
    const sellMint = verifiedSell?.mintEvidence;
    const plannedInput = "inputAtoms" in request.input ? request.input.inputAtoms : sellMint
      ? rawInvestmentQuantity(request.input.inputQuantity, sellMint, currentTime()) : undefined;
    const quantity = retryKey ? executableTarget.current?.quantity : "inputQuantity" in request.input ? request.input.inputQuantity : undefined;
    if (retryKey && quantity && (!sellMint || rawInvestmentQuantity(quantity, sellMint, currentTime()) !== plannedInput)) {
      executableTarget.current = null;
      setPending(false);
      setIssue("expired");
      return;
    }
    const executable = (direct || previous) && confirmationAvailable && wallet ? { wallet, key: retryKey ?? crypto.randomUUID() } : undefined;
    if (direct) {
      const funds = investmentBalance(asset, request.direction, wallet, evidenceFor(request.direction), currentTime());
      if (!executable || !funds) { setPending(false); setIssue("balanceExpired"); return; }
      if (!plannedInput || BigInt(plannedInput) === BigInt(0)) { setPending(false); setIssue("invalidAmount"); return; }
      if (BigInt(plannedInput) > funds.available) { setPending(false); setIssue(request.direction === "buy" ? "insufficientFunds" : "insufficientQuantity"); return; }
    }
    if (executable) executableTarget.current = { request: plannedInput ? { ...request, input: { inputAtoms: plannedInput } } : request,
      previous, requiresBalance, key: executable.key, quantity };
    const result = await requests.run({ ...request, plannedInput,
      executable, slippage: activeSlippage }, !executable);
    if (!result) return;
    if (executable && executableTarget.current) executableTarget.current.key = executable.key;
    setPending(false);
    const time = currentTime();
    setNow(time);
    if ("issue" in result) {
      setIssue(result.issue);
      setProviderMessage("message" in result ? result.message : undefined);
      setRetryAt("retryAfterMs" in result && typeof result.retryAfterMs === "number" ? time + result.retryAfterMs : undefined);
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
    if (!previous && !executable) {
      setPreview(quote);
      return;
    }
    if (!review) focusNext.current = "review";
    executableTarget.current = null;
    setPreview(quote);
    setOperation(current => current && ["prepared", "signing", "pending"].includes(current.state) ? current : undefined);
    setReview(quote);
    setUpdated(Boolean(previous && (investmentTermsChanged(previous, quote) ||
      (JSON.stringify({ ...previous.costs, alternative: undefined }) !==
        JSON.stringify({ ...quote.costs, alternative: undefined })))));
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
    setRetryAt(undefined);
    setDiagnostic(undefined);
    setPending(false);
    setNow(currentTime());
    const request = exact
      ? { asset, direction, input: { inputAtoms: exact } }
      : buildRequest(amount, direction, shortcut);
    if (request && !document.hidden && !canary) {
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
    setRetryAt(undefined);
    setDiagnostic(undefined);
    setPreview(undefined);
    setSide(direction);
    setAmount(text);
    setShortcut(portion?.atoms);
    setPercent(portion?.percent);
    setNow(currentTime());
    const request = buildRequest(text, direction, portion?.atoms);
    if (request && !document.hidden && !canary) {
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
      void requestPrice({ asset, direction: side, input: { inputAtoms: review.requestInputAtoms ?? review.inputAtoms } }, review);
      return;
    }
    if (executableTarget.current) {
      const { request, previous, requiresBalance, key } = executableTarget.current;
      void requestPrice(request, previous, requiresBalance, undefined, true, key);
      return;
    }
    const request = buildRequest(amount, side, shortcut);
    if (request) void requestPrice(request, undefined, canary, undefined, canary);
  }

  const refreshIndicativeExpiry = useEffectEvent(() => {
    if (canary || !displayed || displayed.approval || review && confirmationAvailable || pending || issue ||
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
    if (!request) return;
    if (canary) {
      const target = executableTarget.current;
      void requestPrice(target?.request ?? request, undefined, true, undefined, true, target?.key);
      return;
    }
    if (!preview) return;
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
      setSigningIssue("signingUnavailable");
      console.warn("investment_signing_failed", { stage: "wallet", reason: "wallet_unavailable" });
      return;
    }
    confirming.current = true;
    const attempt = new AbortController();
    signingAttempt.current = attempt;
    const traceId = crypto.randomUUID();
    const report = (stage: SigningDiagnosticStage, reason?: SigningDiagnosticReason,
      response?: { responseKind: "transaction" | "signature" | "invalid"; byteLength: number | null }) => {
      reportSigningDiagnostic(wallet, id, { traceId, stage,
        ...(reason ? { reason } : {}),
        ...(response ? { responseKind: response.responseKind, ...(response.byteLength === null ? {} : { byteLength: response.byteLength }) } : {}),
      });
    };
    const onSigningVisibility = () => {
      if (document.hidden) report("signing-page-hidden");
    };
    document.addEventListener("visibilitychange", onSigningVisibility);
    setSigningIssue(undefined);
    setSigningInProgress(true);
    let stage: "approval" | "packet" | "validation" | "requesting" | "signature" | "submission" = "approval";
    const params = { operationId: id };
    // Use approval if provided (new review), otherwise use operation state (resume)
    const commitment = approval?.commitment ?? operation?.commitment;
    const messageCommitment = approval?.messageCommitment ?? operation?.messageCommitment;
    try {
      if (approval && !approval.managed && (approval.approvalRequired || !approval.messageCommitment)) {
        const result = await canaryAction(wallet, "approve", approval, attempt.signal);
        if (result.status !== "prepared") throw new Error("investment-already-started");
      }
      attempt.signal.throwIfAborted();
      stage = "packet";
      const packet = await canaryAction(wallet, "sign", { ...params, traceId,
        ...(commitment ? { commitment } : {}) }, attempt.signal);
      if (!Number.isFinite(packet.expiresAt) || currentTime() >= packet.expiresAt ||
          messageCommitment && packet.messageCommitment !== messageCommitment) {
        report("expired-before-submit", "expired");
        throw new Error("expired-or-changed-canary-packet");
      }
      const chain = "solana:mainnet";
      stage = "validation";
      const signed = await signApprovedPrivyTransaction({
        executionMode: packet.executionMode,
        authenticatedUserId: user.id, verifiedAssociatedAddresses: [wallet], selectedAddress: wallet,
        wallet: privySigningWallet(connected, signTransaction, {
          embedded: user.linkedAccounts.some(account => account.type === "wallet" && account.chainType === "solana" &&
            account.walletClientType === "privy" && account.address === wallet),
          ...(packet.expiresAt === Number.MAX_SAFE_INTEGER ? {} : { expiresAt: packet.expiresAt }),
          signal: attempt.signal,
        }),
        chain, encodedTransaction: packet.transaction, expected: { ...packet.expected,
          ...(packet.lookupTables ? { lookupTables: new Map(packet.lookupTables) } : {}) },
        approval: { userId: user.id, wallet, chain, messageCommitment: packet.messageCommitment },
        onMismatch: comparison => reportSigningDiagnostic(wallet, id, {
          traceId, stage: "message-comparison", reason: "modified-message-bytes", comparison,
        }),
        onStage: (value, detail) => {
          stage = value;
          if (value === "requesting") report("signing-requested");
          else report("wallet-response-received", undefined, detail);
        },
      });
      attempt.signal.throwIfAborted();
      if (currentTime() >= packet.expiresAt) {
        report("expired-before-submit", "expired");
        throw new PrivySigningFailure("timeout");
      }
      stage = "submission";
      const summary = review && { direction: review.direction, input: review.input, output: review.output };
      setReview(undefined);
      setOperation({ id, executionMode: packet.executionMode, state: "pending", observedAt: currentTime(), summary });
      const submitted = await canaryAction(wallet, "submit", { ...params, traceId,
        ...(commitment ? { commitment } : {}),
        signedTransaction: btoa(String.fromCharCode(...signed)) }, attempt.signal);
      const operationResult = { ...submitted, id, state: submitted.status, summary: submitted.summary ?? summary };
      setOperation(operationResult);
      if (operationResult.state === "finalized" && operationResult.providerStatus === "succeeded") {
        void queryClient.invalidateQueries({ queryKey: ["private"] });
      }
    } catch (error) {
      const reason = attempt.signal.aborted ? "unmounted" : error instanceof PrivySigningFailure ? error.reason :
        error instanceof DOMException && error.name === "TimeoutError" ? "timeout" : "failed";
      const message = error instanceof Error ? error.message : "";
      const failureReason = error instanceof CanaryOperationError ? error.reason : undefined;
      if (attempt.signal.aborted) report("signing-cancelled", "unmounted");
      else if (reason === "cancelled") report("signing-cancelled", "cancelled");
      else if (failureReason === "invalid-response" || message === "invalid-wallet-response") report("signing-failed", "invalid-response");
      else if (failureReason === "invalid-signature" || message === "invalid-transaction-signature" || message === "invalid-wallet-signature") {
        report("signature-verification-failed", "invalid-signature");
      } else if (failureReason === "modified-message-bytes" || message === "changed-transaction-message") {
        report("signature-verification-failed", "modified-message-bytes");
      } else if (failureReason === "modified-signature-slot" || message === "changed-signature-slot") {
        report("signature-verification-failed", "modified-signature-slot");
      } else if (failureReason === "unapproved-message" || message === "unapproved-transaction-message") {
        report("signature-verification-failed", "unapproved-message");
      } else if (failureReason === "expired" || message === "expired-canary-order" || message === "expired-or-changed-canary-packet") {
        report("expired-before-submit", "expired");
      } else if (stage === "submission") report("submission-failed", "server-rejected");
      else report("signing-failed", reason === "timeout" ? "timeout" : reason === "unmounted" ? "unmounted" : "sdk-rejected");
      console.warn("investment_signing_failed", { stage, reason });
      if (mounted.current && !attempt.signal.aborted) {
        setReview(undefined);
        // The server only returns this rejection after atomically retiring
        // an unsubmitted build. Conflicts and transport errors keep polling.
        if (failureReason === "invalid-response" &&
            (review?.providerEconomics?.executionMode === "build" || operation?.executionMode === "build")) {
          setOperation({ id, state: "expired", executionMode: "build", providerStatus: "unavailable", providerMessage: message });
          return;
        }
        // A local message rejection precedes submit. Keep tracking this order so a
        // subsequent server observation of a real submission still takes precedence.
        const incompleteBuild = message === "invalid-wallet-response" &&
          (review?.providerEconomics?.executionMode === "build" || operation?.executionMode === "build");
        if (stage !== "submission" && !(error instanceof CanaryOperationError) &&
            (message === "changed-transaction-message" || incompleteBuild) &&
            (approval?.managed || operation?.providerStatus === "approved")) {
          setOperation({ id, state: "prepared", messageMismatch: true });
          return;
        }
        if (message && message !== "canary-operation-unavailable") setProviderMessage(message);
        if (stage === "submission" && message) {
          setOperation(current => current ? { ...current, providerMessage: message } : current);
        }
        if (stage !== "submission") {
          setOperation(undefined);
          setSigningIssue(reason === "cancelled" ? "signingCancelled" : reason === "timeout" ? "signingTimedOut" : "signingUnavailable");
        }
      }
    } finally {
      document.removeEventListener("visibilitychange", onSigningVisibility);
      signingAttempt.current = null;
      confirming.current = false;
      if (mounted.current) setSigningInProgress(false);
    }
  }

  function confirm() {
    const time = currentTime();
    if (confirmationBlock(time) || !review?.approval) {
      setNow(time);
      return;
    }
    void dispatch(review.approval.operationId, review.approval);
  }

  async function declineFunding() {
    const fundingId = operation?.fundingId;
    if (!wallet || !fundingId || pending || confirming.current) return;
    setPending(true);
    setIssue(undefined);
    try {
      await canaryAction(wallet, "decline", { operationId: fundingId });
      setOperation({ id: fundingId, state: "finalized", stage: "partial-completion", fundingId, declined: true });
    } catch {
      setIssue("orderUnavailable");
    } finally {
      setPending(false);
    }
  }

  const finish = useEffectEvent((id: string, result: {
    status: IntentStatus; stage?: ExecutionStage; settlement?: Operation["settlement"]; wasPending?: boolean; submittedAt?: number; settledAt?: number;
    portfolioEffects?: PortfolioSettlement; settlementSlot?: string; providerStatus?: string; providerResult?: Operation["providerResult"];
  }, tracked: boolean) => {
    if (!mounted.current || result.status !== "finalized" || !(tracked || result.wasPending)) return;
    if (wallet && result.stage === "investment-finalized") {
      void queryClient.invalidateQueries({ queryKey: investmentHistoryKey(wallet) });
    }
    const effects = result.portfolioEffects;
    const applied = wallet && effects?.operationId === id &&
      applySettlementToCache(queryClient, wallet, effects, currentTime(), settlementPosition(asset.assetId, verifiedSell?.mintEvidence));
    if (result.providerStatus === "succeeded" && wallet) {
      void queryClient.invalidateQueries({ queryKey: ["private"] });
    } else if (!applied && wallet) void refreshAfterSettlement(queryClient, id, result.settlementSlot, wallet, asset.assetId);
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
    setCompletion({ key, settlement: result.settlement, signature: result.providerResult?.signature });
  });
  const operationId = operation?.id;
  const operationState = operation?.state;
  const operationStage = operation?.stage;
  const operationUncertain = operation?.uncertain;
  const operationCanResume = operation?.canResumeSigning;
  const operationObservedAt = operation?.observedAt;
  useEffect(() => {
    // Recovery reads use the verified server session even while the wallet SDK is initializing.
    if (!canary || !wallet || (operationState && !["prepared", "signing", "pending"].includes(operationState))) return;
    const controller = new AbortController();
    let timeout: ReturnType<typeof setTimeout>;
    let checking = false;
    let finished = false;
    let failures = 0;
    async function check() {
      if (checking || finished || controller.signal.aborted) return;
      checking = true;
      clearTimeout(timeout);
      let repeat = true;
      try {
        const result = operationId
          ? await canaryAction(wallet, "status", { operationId }, controller.signal)
          : await canaryAction(wallet, "current", { assetId: asset.assetId }, controller.signal);
        if (controller.signal.aborted) return;
        failures = 0;
        const id = operationId ?? result.operationId;
        let dismissed = dismissedId;
        try { dismissed ??= sessionStorage.getItem(dismissalKey) ?? undefined; } catch { /* Storage may be disabled. */ }
        if (id && id === dismissed) setDismissedId(dismissed);
        setStatusReady(true);
        repeat = Boolean(id && id !== dismissed && ["prepared", "signing", "pending"].includes(result.status));
        // Keep checking if dispatch is still running: a terminal observation
        // must be applied after its local state updates have finished.
        if (id && id !== dismissed && confirming.current) repeat = true;
        if (id && id !== dismissed && (result.status !== operationState || result.stage !== operationStage || result.uncertain !== operationUncertain ||
            result.canResumeSigning !== operationCanResume) && !confirming.current) {
          setOperation(previous => {
            const base = previous?.id === id ? previous : undefined;
            return { ...base, id, state: result.status, stage: result.stage,
              fundingId: result.fundingId ?? base?.fundingId,
              expiredUnsubmitted: result.expiredUnsubmitted, uncertain: result.uncertain, declined: result.declined,
              canResumeSigning: result.canResumeSigning, settlement: result.settlement ?? base?.settlement,
              summary: result.summary ?? base?.summary, submittedAt: result.submittedAt ?? base?.submittedAt,
              observedAt: operationObservedAt ?? currentTime(),
              commitment: result.commitment ?? base?.commitment,
              messageCommitment: result.messageCommitment ?? base?.messageCommitment,
              executionMode: result.executionMode ?? base?.executionMode,
              providerStatus: result.providerStatus ?? base?.providerStatus,
              providerResult: result.providerResult ?? base?.providerResult,
              providerMessage: result.providerMessage ?? base?.providerMessage };
          });
          const tracked = Boolean(operationId);
          finish(id, result, tracked);
          // `current` can return an older finalized investment; only the operation
          // this ticket is tracking may close the review the Owner is editing.
          if (tracked && result.status === "finalized" && result.stage === "investment-finalized") setReview(undefined);
        }
      } catch {
        // Keep the latest durable state visible during intermittent failures.
        failures++;
      } finally {
        checking = false;
        finished = !repeat;
        if (!controller.signal.aborted && repeat && document.visibilityState === "visible") {
          const interval = operationState === "pending" ? 2_000 : 4_000;
          timeout = setTimeout(check, Math.min(16_000, interval * 2 ** Math.min(failures, 3)));
        }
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
  }, [canary, wallet, asset.assetId, operationId, operationState, operationStage, operationUncertain, operationCanResume,
    operationObservedAt, dismissedId, dismissalKey, queryClient, signingIssue]);
  const operationTitle = operation && (operation.declined ? t("investment.purchaseDeclined") :
    operation.state === "failed" && operation.fundingId && operation.stage === "partial-completion"
      ? t("investment.purchaseFailedAfterPreparation") : operation.uncertain ? t("investment.checkingSubmission") : operation.stage ? t(`investment.execution.${operation.stage}`) :
    t(investmentOperationState(operation.state).title));
  const canDecline = operation?.stage === "funding-finalized" ||
    operation?.stage === "partial-completion" && operation.expiredUnsubmitted;
  const signingStatus = signingIssue && <p className="ds-ticket__message" role="status">{t(`investment.${signingIssue}`)}</p>;
  const transactionLink = <TransactionSignatureLink signature={operation?.providerResult?.signature}
    cluster="mainnet" label={t("investment.transactionSignature")} />;
  const fundingActions = canDecline || operation?.canResumeSigning ? <>
    {!review && operation?.canResumeSigning && operation.id && <Button variant="secondary" size="sm"
      loading={pending || signingInProgress} onClick={() => void dispatch(operation.id!)}>{t("investment.resume")}</Button>}
    {canDecline && <Button variant="secondary" size="sm" disabled={pending || signingInProgress}
      onClick={() => void declineFunding()}>{t("investment.declinePurchase")}</Button>}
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

  function retryLabel() {
    if (retryAt === undefined || retryAt <= now) return undefined;
    const seconds = Math.ceil((retryAt - now) / 1000);
    return plural("investment.retryIn", seconds);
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
  const statusIssue = pending ? undefined : (issue === "balanceExpired" && balance ? undefined : issue) ??
    (balanceInvalid ? "balanceExpired" : displayed && !live ? "expired" : undefined);
  function confirmationBlock(time: number) {
    if (!review?.approval) return "confirmationUnavailable";
    if (!authenticated || !user) return "sessionExpired";
    if (!wallet || !wallets.some(entry => entry.address === wallet)) return "connectToConfirm";
    if (!statusReady) return "checkingTitle";
    if (pending || signingInProgress) return "loading";
    if (statusIssue) return statusIssue;
    if (!freshInvestmentQuote(review, time)) return "expired";
    if (shortcut) {
      const funds = investmentBalance(asset, side, wallet, currentEvidence, time);
      if (!funds || BigInt(shortcut) > funds.available) return "balanceExpired";
    }
    if (operation?.state === "pending" || operation?.uncertain || operation?.state === "signing" ||
        operation?.state === "prepared" && operation.id !== review.approval.operationId) return "anotherOrder";
    if (operation?.id === review.approval.operationId && operation &&
        (operation.state !== "prepared" || operation.submittedAt !== undefined)) return "orderNoLongerAvailable";
  }
  const retry = statusIssue !== "sessionExpired" && statusIssue !== "invalidAmount" &&
    statusIssue !== "insufficientFunds" && statusIssue !== "insufficientQuantity" && statusIssue !== "balanceExpired";
  const formatAmount = (value: string, cash: boolean) => decimal(value, {
    minimumFractionDigits: cash ? 2 : 0, maximumFractionDigits: 20,
  });
  const denomination = (cash: boolean) => cash ? "USDC" : asset.symbol;
  const format = (value: string, cash: boolean) => formatAmount(value, cash) + " " + denomination(cash);
  const moneyPrice = displayed && (displayed.price === "0" ? "< " + format("0.000000000001", true)
    : decimal(displayed.price, { minimumFractionDigits: 2, maximumFractionDigits: /^0\.0/u.test(displayed.price) ? 12 : 4 }) + " USDC");
  const referencePrice = Number(referencePriceUsd);
  const indicativeValid = canary && !displayed && Number.isFinite(referencePrice) && referencePrice > 0 && parsed.kind === "valid";
  const indicativeInput = parsed.kind === "valid"
    ? buying ? Number(amount) : "inputQuantity" in parsed.input ? Number(parsed.input.inputQuantity) : NaN : NaN;
  const indicativeOutput = indicativeValid && Number.isFinite(indicativeInput)
    ? buying ? indicativeInput / referencePrice : indicativeInput * referencePrice : NaN;
  const indicativePriceText = indicativeValid
    ? `≈ ${number(referencePrice, { minimumFractionDigits: 2, maximumFractionDigits: 8 })} USD` : undefined;
  const indicativeOutputText = Number.isFinite(indicativeOutput)
    ? `${number(indicativeOutput, { minimumFractionDigits: 0, maximumFractionDigits: buying ? 8 : 2 })} ${buying ? asset.symbol : "USDC"}` : undefined;
  const buyingLabel = t(buying ? "broker.buy" : "broker.sell");
  const amountLabel = t(buying ? "investment.buyAmount" : "investment.sellAmount");
  const outputLabel = t(buying ? "investment.estimatedShares" : "investment.estimatedProceeds");
  const shared = { logo, ticker: asset.symbol, name: asset.name };
  const financial = (value: string | undefined | false) => value
    ? <FinancialText>{value}</FinancialText>
    : <span aria-label={t("investment.estimateUnavailable")}>—</span>;
  const estimatedRows = [
    { label: t(review?.verifiedCosts ? "investment.verifiedOrderPrice" : review ? "investment.orderPrice" : "investment.estimatedPrice"),
      value: financial((review || live) && moneyPrice || !displayed && indicativePriceText) },
    { label: outputLabel, value: financial((review || live) && displayed ? format(displayed.output, !buying)
      : !displayed ? indicativeOutputText : undefined) },
  ];

  const began = operation?.submittedAt ?? operation?.observedAt;
  useEffect(() => {
    if (operation?.state !== "pending" || began === undefined) return;
    const timeout = setTimeout(() => setNow(currentTime()), Math.max(0, began + extendedProcessingMs - currentTime()));
    return () => clearTimeout(timeout);
  }, [operation?.state, began]);

  if (review && !signingInProgress && operation?.state !== "pending") {
    const seconds = Math.max(1, Math.ceil((Math.min(review.quoteUntil, review.mintUntil) - now) / 1000));
    const plan = review.costs;
    const label = t(buying ? "investment.confirmBuy" : "investment.confirmSell");
    const blocked = confirmationBlock(now);
    // Additional costs use the existing USDC presentation estimate first and
    // keep the exact SOL amount reachable. A tiny nonzero cost never rounds to
    // zero, and an amount that is actually spent is never described as free.
    const costText = (value: string | null, sol: string | undefined, includeSol: boolean) => {
      const cost = reviewCost(value, sol);
      if (!cost) return t("investment.costUnknown");
      const usable = cost.usdc === undefined ? `${cost.sol} SOL`
        : cost.usdc.digits === "below" ? "< 0.000000001 USDC"
        : `≈ ${decimal(cost.usdc.value, { minimumFractionDigits: 2, maximumFractionDigits: cost.usdc.digits })} USDC`;
      return includeSol && cost.sol !== undefined && `${cost.sol} SOL` !== usable ? `${usable} · ${cost.sol} SOL` : usable;
    };
    const primaryAmount = reviewPrimary(review);
    const economics = review.providerEconomics;
    const build = economics?.executionMode === "build";
    const network = build ? solFee(economics.networkFeeLamports) : undefined;
    const rent = build ? solFee(economics.rentFeeLamports) : undefined;
    const requiredSol = network && rent && economics
      ? solFee(String(BigInt(String(economics.networkFeeLamports)) + BigInt(String(economics.rentFeeLamports)))) : undefined;
    const minimum = reviewMinimum(review);
    const totalRow = build ? null : reviewTotalRow(review);
    const costSummary = plan
      ? plan.sponsored ? t("investment.covered")
        : reviewCost(plan.additional, plan.additionalSol) ? costText(plan.additional, plan.additionalSol, false) : undefined
      : undefined;
    const hasAdditionalCost = Number(plan?.additional ?? 0) > 0 || Number(plan?.additionalSol ?? 0) > 0;
    const requested = !buying && !shortcut && parsed.kind === "valid" && "inputQuantity" in parsed.input &&
      parsed.input.inputQuantity !== review.input ? parsed.input.inputQuantity : undefined;
    const priceImpact = priceImpactText(review);
    const adverseImpact = review.priceImpactBps !== undefined && !review.priceImpactFavorable && review.priceImpactBps > 0;
    const platformFee = economics?.platformFee && typeof economics.platformFee === "object" &&
      !Array.isArray(economics.platformFee) ? economics.platformFee as Record<string, unknown> : undefined;
    const feeMint = typeof platformFee?.feeMint === "string" ? platformFee.feeMint :
      typeof economics?.feeMint === "string" ? economics.feeMint : undefined;
    const feeDecimals = feeMint === asset.mint ? asset.decimals : feeMint === "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" ? 6 : undefined;
    const payerText = (payer: unknown) => typeof payer === "string"
      ? payer === wallet ? t("investment.selectedWallet") : `${payer.slice(0, 4)}…${payer.slice(-4)}` : undefined;
    const providerRows = build ? [] : [
      ...(typeof economics?.router === "string" ? [{ label: t("investment.jupiterRouter"), value: economics.router }] : []),
      ...(typeof economics?.gasless === "boolean" ? [{ label: t("investment.jupiterGasless"),
        value: economics.gasless ? t("investment.yes") : t("investment.no") }] : []),
      ...(typeof economics?.feeBps === "number" && Number.isFinite(economics.feeBps)
        ? [{ label: t("investment.jupiterFeeRate"), value: number(economics.feeBps / 10_000, { style: "percent", maximumFractionDigits: 4 }) }] : []),
      ...(feeMint ? [{ label: t("investment.jupiterFeeMint"),
        value: feeMint === asset.mint ? asset.symbol : feeMint === "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" ? "USDC" : feeMint }] : []),
      ...(platformFee && feeDecimals !== undefined && tokenAmount(platformFee.amount, feeDecimals)
        ? [{ label: t("investment.jupiterPlatformFee"), value: `${tokenAmount(platformFee.amount, feeDecimals)} ${feeMint === asset.mint ? asset.symbol : "USDC"}` }] : []),
      ...(typeof platformFee?.feeBps === "number" && Number.isFinite(platformFee.feeBps)
        ? [{ label: t("investment.jupiterPlatformFeeRate"), value: number(platformFee.feeBps / 10_000, { style: "percent", maximumFractionDigits: 4 }) }] : []),
      ...(["signatureFeeLamports", "prioritizationFeeLamports", "rentFeeLamports"] as const).flatMap((key, index) => {
        const value = solFee(economics?.[key]);
        const payerKey = (["signatureFeePayer", "prioritizationFeePayer", "rentFeePayer"] as const)[index];
        const payer = payerText(economics?.[payerKey]);
        const label = [t("investment.jupiterSignatureFee"), t("investment.jupiterPriorityFee"), t("investment.jupiterRentFee")][index];
        return value ? [{ label,
          value: payer ? `${value} · ${payer}` : value }] : [];
      }),
    ];
    const providerDetails = providerRows.length ? <details className="ds-ticket__details">
      <summary>{t("investment.jupiterEconomics")}</summary><KeyValueList items={providerRows} />
      <p className="ds-ticket__message">{t("investment.jupiterReferenceWarning")}</p>
    </details> : null;
    const rows = [
      ...(requested ? [{ label: t("investment.requestedQuantity"), value: financial(format(requested, false)) }] : []),
      { label: outputLabel, value: financial(format(review.output, !buying)) },
      ...(build ? [
        { label: t(buying ? "investment.verifiedMinimumShares" : "investment.verifiedMinimumProceeds"),
          value: financial(format(review.minimum, !buying)) },
        { label: t("investment.requiredSol"), value: financial(requiredSol) },
      ] : []),
    ];
    const orderDetails = <details className="ds-ticket__details">
      <summary>{t("investment.orderDetails")}</summary>
      <KeyValueList items={[
        ...(moneyPrice ? [{ label: t(plan || build ? "investment.verifiedOrderPrice" : "investment.estimatedPrice"), value: financial(moneyPrice) }] : []),
        ...(buying && primaryAmount.key === "investment.usdcDebit" && primaryAmount.value !== review.input
          ? [{ label: t("investment.buyAmount"), value: financial(format(review.input, true)) }] : []),
        ...(!build && minimum ? [{ label: t(minimum.key), value: financial(format(minimum.value, !buying)) }] : []),
        { label: t("investment.slippageRow"), value: financial(slippageText(review)) },
        ...(priceImpact ? [{ label: t("investment.priceImpactRow"), value: financial(priceImpact) }] : []),
        ...(totalRow ? [{ label: t(totalRow.key), value: "value" in totalRow
          ? financial(format(totalRow.value, true)) : t("investment.totalUnconfirmed") }] : []),
      ]} />
    </details>;
    const costDetails = <details className="ds-ticket__details">
      <summary>{t("investment.costDetails")}{costSummary ? ` · ${costSummary}` : ""}</summary>
      {build ? <>
        <KeyValueList items={[
          { label: t("investment.networkCost"), value: financial(network) },
          { label: t("investment.rentDeposit"), value: financial(rent) },
        ]} />
        <p className="ds-ticket__message">{t("investment.solPayer")}</p>
      </> : plan ? <>
        <p>{t("investment.embeddedFee")} {decimal(plan.tradingRate, { style: "percent", maximumFractionDigits: 2 })}. {t("investment.embeddedInQuote")}</p>
        {!plan.sponsored && <p>{t("investment.additionalNetworkFees")} {costText(plan.network, plan.networkSol, true)}</p>}
        {plan.setupRequired && <p>{t("investment.accountDeposit")} {plan.setup === "0" ? t("investment.covered") : costText(plan.setup, plan.setupSol, true)}</p>}
        {(Number(plan.networkSol) > 0 || Number(plan.setupSol) > 0) && <p className="ds-ticket__message ds-ticket__costNote">{t("investment.solPayer")}</p>}
        {plan.setupRequired && <p className="ds-ticket__message ds-ticket__costNote">{t("investment.accountDepositOnce")}</p>}
        {plan.sponsored && <p className="ds-ticket__message ds-ticket__costNote">{t("investment.sponsorshipScope")}</p>}
        {!plan.sponsored && hasAdditionalCost && <p className="ds-ticket__message ds-ticket__costNote">{t("investment.existingNetworkBalance")}</p>}
        {!plan.sponsored && plan.alternative && now < plan.alternative.expiresAt && live &&
          <p className="ds-ticket__message">{t("investment.sponsoredAt")} {format(plan.alternative.amount, true)}, {t("investment.sponsoredCovered")}</p>}
        <p className="ds-ticket__message ds-ticket__costNote">{t("investment.costEstimateLimit")}</p>
      </> : <>
        {review.tradingRate && <p>{decimal(review.tradingRate, { style: "percent", maximumFractionDigits: 2 })} {t(review.verifiedCosts ? "investment.verifiedFeeRate" : "investment.indicativeFeeRate")}</p>}
        {!review.verifiedCosts && <p className="ds-ticket__message">{t("investment.feesUnconfirmed")}</p>}
      </>}
    </details>;
    // `current` can return an older finalized investment while a new review is
    // being prepared. Its stage title belongs to the historical order, not this
    // review, so keep it out of the new review while retaining active statuses.
    const showOperationTitle = operation && !(operation.state === "finalized" && operation.id !== review.approval?.operationId);
    return <InvestmentTicket {...shared} kind="review" title={t("investment.review")} headingId={headingId}
      back={{ label: t("investment.back"), run: back }} sideLabel={buyingLabel}
      primaryLabel={t(primaryAmount.key)}
      primary={formatAmount(primaryAmount.value, primaryAmount.cash)} denomination={denomination(primaryAmount.cash)} rows={rows}
      details={<>{orderDetails}{costDetails}{providerDetails}</>}
      validity={<>
        {showOperationTitle && operationTitle && <p className="ds-ticket__message" role="status">{operationTitle}</p>}
        {showOperationTitle && transactionLink}
        {signingStatus}
        {providerMessage && <p className="ds-ticket__message" role="alert">{providerMessage}</p>}
        {fundingActions}
        {!build && !plan && live && !statusIssue && !pending && <p className="ds-ticket__message">{plural("investment.validFor", seconds)}</p>}
        {updated && live && !statusIssue && !pending && <p className="ds-ticket__message" role="status">{t("investment.updated")}</p>}
        {pending && <p className="ds-ticket__message" role="status">{t("investment.loading")}</p>}
        {statusIssue && <StateMessage kind={statusIssue === "expired" ? "stale" : "unavailable"}
          title={t(`investment.${statusIssue}`)}
          action={retry && <Button variant="secondary" size="sm" loading={pending} disabled={retryAt !== undefined && retryAt > now} onClick={refresh}>{retryLabel() ?? t("investment.refresh")}</Button>} />}
        {review.slippageBps !== undefined && review.slippageBps > slippageLimits.warningAboveBps &&
          <p className="ds-ticket__warning" role="alert">{t("investment.slippageHigherWarning")}</p>}
        {adverseImpact && priceImpact && <p className={(review.priceImpactBps ?? 0) > 100 ? "ds-ticket__warning" : "ds-ticket__message"} role="status">
          {t("investment.priceImpactRow")}: {priceImpact}
        </p>}
        {diagnosticDetails}
      </>}
      instrumentNote={t("investment.instrumentNote")} notice={review.approval
        ? blocked && !pending && !statusIssue ? t(`investment.${blocked}`) : ""
        : t(review.verifiedCosts ? "investment.confirmationUnavailable" : "investment.tradingUnavailable")}
      confirm={label}
      confirmation={review.approval ? { label,
        run: confirm, disabled: Boolean(blocked) } : undefined} />;
  }

  const processing = signingInProgress || operation?.state === "pending";
  const checking = operation?.state === "pending" && (operation.stage === "recovery-required" ||
    (began !== undefined && now - began >= extendedProcessingMs));
  const summary = operation?.summary ?? (review && { input: review.input, output: review.output, direction: review.direction });
  const sale = summary?.direction === "sell";
  const built = operation?.executionMode === "build";
  const notSubmitted = built && operation.providerStatus === "unavailable";
  const statusRows = summary ? [
    { label: t(sale ? "investment.sellAmount" : "investment.buyAmount"), value: financial(format(summary.input, !sale)) },
    ...(summary.output === undefined ? [] : [
      { label: t(built && operation?.state === "finalized" ? "investment.received" : sale ? "investment.estimatedProceeds" : "investment.estimatedShares"), value: financial(format(summary.output, sale)) },
    ]),
    ...(built && operation?.settlement?.nativeCosts ? [{
      label: t("investment.additionalFees"), value: financial(`${operation.settlement.nativeCosts} SOL`),
    }] : []),
  ] : undefined;

  if (operation?.providerStatus && ["succeeded", "failed"].includes(operation.providerStatus) &&
      operation.id && operation.id !== dismissedId) {
    const success = operation.providerStatus === "succeeded";
    return <InvestmentTicket {...shared} kind="status" state="notice"
      title={t(success ? sale ? "investment.saleSuccessTitle" : "investment.successTitle" : "investment.failedTitle")}
      description={operation.providerMessage ?? t(!success ? "investment.orderUnsuccessful" : built ? "investment.chainSuccess" : "investment.providerSuccess")}
      rows={statusRows}
      actions={<>
        {transactionLink}
        <Link href="/portfolio" className="ds-button ds-button--primary ds-button--lg ds-button--full">
          {t("broker.portfolio.link")}
        </Link>
        <Button size="md" variant="secondary" fullWidth onClick={() => {
          void dismiss(operation.id!);
          back();
        }}>{t("investment.backToOrder")}</Button>
      </>} />;
  }

  if (operation?.messageMismatch && operation.id && operation.id !== dismissedId && operation.state === "prepared" &&
      !processing && !operation.uncertain && operation.submittedAt === undefined) {
    const id = operation.id;
    return <InvestmentTicket {...shared} kind="status" state="notice"
      title={t("investment.notSubmitted")} description={t("investment.walletChangedOrder")}
      actions={<>
        {providerMessage && <p className="ds-ticket__message" role="alert">{providerMessage}</p>}
        <Button size="md" fullWidth loading={pending} onClick={async () => {
          setPending(true);
          try {
            // Don't hide a concurrent submission if the server refuses dismissal.
            await canaryAction(wallet, "dismiss", { operationId: id });
            setProviderMessage(undefined);
            clearUnsubmitted(id);
            back();
          } catch {
            setProviderMessage(t("investment.dismissFailed"));
            setPending(false);
          }
        }}>{t("investment.backToOrder")}</Button>
      </>} />;
  }

  if (processing || operation?.id && operation.id !== dismissedId && operation.stage !== "investment-finalized") {
    const id = operation?.id;
    const dismissible = id && !processing && !canDecline &&
      (operation.state === "expired" || operation.state === "failed" || operation.state === "finalized" ||
        operation.state === "prepared");
    const continues = operation?.fundingId && !processing &&
      ["funding-finalized", "partial-completion", "refreshed-investment-review"].includes(operation.stage ?? "");
    return <InvestmentTicket {...shared} kind="status" state={checking ? "checking" : processing ? "processing" : "notice"}
      title={t(checking ? "investment.checkingTitle" : processing ? "investment.orderProcessing"
        : notSubmitted ? "investment.notSubmitted"
        : operation?.state === "expired" ? "investment.expiredTitle" : operation?.state === "failed" ? "investment.failedTitle" : "investment.orderStatus")}
      description={checking ? t("investment.checkingDescription") : processing
        ? t(sale ? "investment.processingSale" : "investment.processingDescription")
        : notSubmitted ? operation.providerMessage
        : operation?.expiredUnsubmitted ? t("investment.expiredUnsubmitted")
        : operation?.state === "signing" ? t("investment.signingAwaitingExpiry") : operationTitle}
      rows={processing ? statusRows : undefined}
      actions={<>
        {continues && <p className="ds-ticket__message">{t("investment.fundsRemain")}</p>}
        {signingStatus}
        {operation?.providerMessage && !notSubmitted && <p className="ds-ticket__message" role="status">{operation.providerMessage}</p>}
        {transactionLink}
        {fundingActions}
        {issue && !processing && <StateMessage kind="unavailable" title={t(`investment.${issue}`)} />}
        {processing && !checking && <Button size="lg" fullWidth disabled>{t("investment.processingAction")}</Button>}
        {checking && <Link href="/portfolio"
          className="ds-button ds-button--primary ds-button--lg ds-button--full">{t("broker.portfolio.link")}</Link>}
        {dismissible && <Button size="md" variant="secondary" fullWidth onClick={() => {
          void dismiss(id);
          back();
        }}>{t("investment.backToOrder")}</Button>}
      </>} />;
  }

  const insufficient = Boolean(balance && parsed.kind === "valid" && parsed.input.inputAtoms !== undefined &&
    BigInt(parsed.input.inputAtoms) > balance.available);
  const directReady = canary && authenticated && Boolean(wallet) && confirmationAvailable && Boolean(balance) && Boolean(buildRequest(amount, side, shortcut)) && !insufficient;
  const needsPrice = !canary && !live && (Boolean(shortcut) || parsed.kind === "valid") && !insufficient && retry;
  const message = canary && Boolean(wallet) && !statusReady ? t("investment.checkingTitle") : pending ? t("investment.loading") : statusIssue ? t(`investment.${statusIssue}`)
    : live ? t("investment.available")
    : parsed.kind !== "valid" ? t(buying ? "investment.enterAmount" : "investment.enterQuantity") : undefined;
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
      change: text => edit(text, side), focus: () => {
        if (canary && wallet && !balanceRefreshing && !investmentBalance(asset, side, wallet, evidenceFor(side), currentTime())) refreshBalance();
      }, error: insufficient ? t("investment.insufficientFunds")
        : parsed.kind === "invalid" || statusIssue === "invalidAmount" ? t("investment.invalidAmount") : undefined }}
    balance={{ label: t(buying ? "detail.availableBalance" : "investment.availableQuantity"),
      value: balance ? format(balance.display, buying) : t("detail.balanceUnavailable"),
      ...(!balance && canary && wallet ? { refresh: { label: t("broker.retry"), run: refreshBalance, loading: balanceRefreshing } } : {}) }}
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
    status={<><p className="ds-ticket__message" role="status">{message}</p>{signingStatus}
      {indicativeValid && !confirmationAvailable && <p className="ds-ticket__message">{t("investment.referencePriceNote")}</p>}
      {providerMessage && <p className="ds-ticket__message" role="alert">{providerMessage}</p>}{diagnosticDetails}
    </>}
    settings={settings}
    action={{ label: statusIssue && retryLabel() || t(!pending && (needsPrice || (live && statusIssue && retry)) ? "investment.refresh" : "investment.review"),
      disabled: (canary && Boolean(wallet) && !statusReady) || (canary ? !directReady : !live && !needsPrice) || (Boolean(statusIssue) && !retry) || (retryAt !== undefined && retryAt > now) || slippageInvalid, loading: pending,
      run: canary ? statusIssue ? refresh : openReview : statusIssue || !live ? refresh : openReview }}
  />
    {completion && <InvestmentCompletion settlement={completion.settlement} signature={completion.signature} symbol={asset.symbol} referenceCostProvider={referenceCostProvider} preferNativeFallback={developmentTrading}
      reference={referenceCostProvider === "jupiter-price-v3" && (costPrices.isFetching || costPrices.isError) ? undefined : costPrices.data}
      referenceUpdatedAt={costPrices.dataUpdatedAt} returnFocusId={inputId} dismiss={() => {
      try { localStorage.setItem(completion.key, "1"); } catch { /* Storage can be unavailable. */ }
      setCompletion(undefined);
    }} />}
  </>;
}
