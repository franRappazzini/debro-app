"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Button, FinancialText, InvestmentTicket, StateMessage, type TradeSide } from "@/components/ui";
import { getI18n } from "@/lib/i18n/index.mts";
import {
  createInvestmentQuoteReader, createLatestInvestmentRequest, exactInputRequest, freshInvestmentQuote,
  investmentBalance, investmentTermsChanged, parseInvestmentInput, percentages, type BalanceEvidence,
  type InvestmentQuote, type Percentage, type PreviewRequest, type QuoteIssue,
} from "@/lib/transactions/investment-preview.mts";
import { useWalletSession } from "./wallet-session";

const readQuote = createInvestmentQuoteReader();
const debounceMs = 500;
const currentTime = () => Date.now();

type Props = {
  asset: PreviewRequest["asset"] & { symbol: string; name: string };
  logo: ReactNode;
  balanceEvidence?: BalanceEvidence;
};

export default function InvestmentOrder(props: Props) {
  const selectedWallet = useWalletSession()?.selected?.address ?? null;
  const balance = props.balanceEvidence;
  return <Order key={JSON.stringify([props.asset.assetId, props.asset.mint, props.asset.tokenProgram, props.asset.decimals,
    selectedWallet, balance?.cluster, balance?.wallet, balance?.mint, balance?.availableAtoms,
    balance?.mintEvidence?.multiplier, balance?.mintEvidence?.scaled])}
    {...props} wallet={selectedWallet} />;
}

function Order({ asset, logo, wallet, balanceEvidence }: Props & { wallet: string | null }) {
  const { t, decimal, plural, number } = getI18n();
  const [side, setSide] = useState<TradeSide>("buy");
  const [amount, setAmount] = useState("");
  const [percent, setPercent] = useState<Percentage>();
  const [shortcut, setShortcut] = useState<string>();
  const [preview, setPreview] = useState<InvestmentQuote>();
  const [review, setReview] = useState<InvestmentQuote>();
  const [updated, setUpdated] = useState(false);
  const [issue, setIssue] = useState<QuoteIssue>();
  const [pending, setPending] = useState(false);
  const [now, setNow] = useState(currentTime);
  const [requests] = useState(() => createLatestInvestmentRequest(readQuote));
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

  const displayed = review ?? preview;
  useEffect(() => {
    if (!displayed && !balanceEvidence) return;
    let timeout: ReturnType<typeof setTimeout>;
    function tick() {
      const time = currentTime();
      setNow(time);
      const deadlines = [displayed?.quoteUntil, displayed?.mintUntil, balanceEvidence?.validUntil,
        balanceEvidence?.mintEvidence?.validUntil].filter((deadline): deadline is number => deadline !== undefined && deadline > time);
      if (deadlines.length) timeout = setTimeout(tick, Math.min(1_000, Math.min(...deadlines) - time));
    }
    // The request and balance check also revalidate synchronously on action.
    timeout = setTimeout(tick, 0);
    return () => clearTimeout(timeout);
  }, [displayed, balanceEvidence]);

  useEffect(() => {
    if (focusNext.current === "review") document.getElementById(headingId)?.focus();
    if (focusNext.current === "input") document.getElementById(inputId)?.focus();
    focusNext.current = null;
  }, [reviewing, headingId, inputId]);

  const balance = investmentBalance(asset, side, wallet, balanceEvidence, now);
  const parsed = parseInvestmentInput(amount, side);
  function buildRequest(text: string, direction: TradeSide, raw?: string): PreviewRequest | null {
    const funds = investmentBalance(asset, direction, wallet, balanceEvidence, currentTime());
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
    const result = await requests.run(request);
    if (!result) return;
    setPending(false);
    const time = currentTime();
    setNow(time);
    if ("issue" in result) {
      setIssue(result.issue);
      if (result.issue === "sessionExpired") {
        setReview(undefined);
        setPreview(undefined);
        setUpdated(false);
      }
      return;
    }
    const { quote } = result;
    if (!freshInvestmentQuote(quote, time)) {
      setIssue("expired");
      return;
    }
    const funds = investmentBalance(asset, request.direction, wallet, balanceEvidence, time);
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
    setReview(quote);
    setUpdated(investmentTermsChanged(previous, quote));
  }

  function edit(text: string, direction: TradeSide, portion?: { percent: Percentage; atoms: string }) {
    clearTimeout(timer.current);
    requests.cancel();
    setPending(false);
    setIssue(undefined);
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

  function back() {
    requests.cancel();
    setPending(false);
    setIssue(undefined);
    setReview(undefined);
    setUpdated(false);
    setNow(currentTime());
    focusNext.current = "input";
  }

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
    { label: t(review ? "investment.orderPrice" : "investment.estimatedPrice"), value: financial((review || live) && moneyPrice) },
    { label: outputLabel, value: financial((review || live) && displayed ? format(displayed.output, !buying) : undefined) },
  ];

  if (review) {
    const seconds = Math.max(1, Math.ceil((Math.min(review.quoteUntil, review.mintUntil) - now) / 1000));
    const fees = t("investment.feesUnconfirmed");
    const requested = !buying && !shortcut && parsed.kind === "valid" && "inputQuantity" in parsed.input &&
      parsed.input.inputQuantity !== review.input ? parsed.input.inputQuantity : undefined;
    return <InvestmentTicket {...shared} kind="review" title={t("investment.review")} headingId={headingId}
      back={{ label: t("investment.back"), run: back }} sideLabel={buyingLabel} primaryLabel={amountLabel}
      primary={formatAmount(review.input, buying)} denomination={denomination(buying)} rows={[
        ...(requested ? [{ label: t("investment.requestedQuantity"), value: financial(format(requested, false)) }] : []),
        ...estimatedRows,
        ...(review.minimum === "0" ? [] : [{ label: t(buying ? "investment.minimumShares" : "investment.minimumProceeds"),
          value: financial(format(review.minimum, !buying)) }]),
        { label: t("investment.tradingCosts"), value: review.tradingRate ? <>
          <FinancialText>{decimal(review.tradingRate, { style: "percent", maximumFractionDigits: 2 })}</FinancialText>
          <span className="ds-ticket__qualifier">{t("investment.indicativeFeeRate")}</span>
        </> : fees },
        { label: t("investment.additionalFees"), value: fees },
        { label: t(buying ? "investment.totalBuy" : "investment.totalSell"), value: t("investment.totalUnconfirmed") },
      ]}
      validity={<>
        {live && !statusIssue && !pending && <p className="ds-ticket__message">{plural("investment.validFor", seconds)}</p>}
        {updated && live && !statusIssue && !pending && <p className="ds-ticket__message" role="status">{t("investment.updated")}</p>}
        {pending && <p className="ds-ticket__message" role="status">{t("investment.loading")}</p>}
        {statusIssue && <StateMessage kind={statusIssue === "expired" ? "stale" : "unavailable"}
          title={t(`investment.${statusIssue}`)}
          action={retry && <Button variant="secondary" size="sm" loading={pending} onClick={refresh}>{t("investment.refresh")}</Button>} />}
      </>}
      instrumentNote={t("investment.instrumentNote")} notice={t("investment.tradingUnavailable")}
      confirm={t(buying ? "investment.confirmBuy" : "investment.confirmSell")} />;
  }

  const insufficient = Boolean(balance && parsed.kind === "valid" && parsed.input.inputAtoms !== undefined &&
    BigInt(parsed.input.inputAtoms) > balance.available);
  const needsPrice = !live && (Boolean(shortcut) || parsed.kind === "valid") && !insufficient && retry;
  const message = pending ? t("investment.loading") : statusIssue ? t(`investment.${statusIssue}`)
    : live ? t("investment.available")
    : parsed.kind !== "valid" ? t(buying ? "investment.enterAmount" : "investment.enterQuantity") : undefined;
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
        const portion = investmentBalance(asset, side, wallet, balanceEvidence, currentTime())?.portion(value);
        if (portion) edit(portion.text, side, { percent: value, atoms: portion.inputAtoms });
      },
    }))}
    rows={[...estimatedRows, { label: t("investment.orderType"), value: t("investment.market") }]}
    status={<p className="ds-ticket__message" role="status">{message}</p>}
    action={{ label: t(!pending && (needsPrice || (live && statusIssue && retry)) ? "investment.refresh" : "investment.review"),
      disabled: (!live && !needsPrice) || (Boolean(statusIssue) && !retry), loading: pending,
      run: statusIssue || !live ? refresh : openReview }}
  />;
}
