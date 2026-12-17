"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Button, Disclosure, FinancialText, Icon, IconButton, KeyValueList } from "@/components/ui";
import { getI18n } from "@/lib/i18n/index.mts";
import { settledCostUsdc, settledJupiterCost, type SettledCostReference } from "@/lib/transactions/settled-cost-reference.mts";
import type { ReferenceCostProvider } from "@/lib/market-data/reference-cost-provider";
import TransactionSignatureLink from "./transaction-signature-link";

export default function InvestmentCompletion({ settlement, signature, symbol, referenceCostProvider, preferNativeFallback = false, reference, referenceUpdatedAt, returnFocusId, dismiss }: {
  settlement: { direction: "buy" | "sell"; input: string; output: string; nativeCosts?: string; additional: string | null };
  signature?: unknown;
  symbol: string;
  referenceCostProvider: ReferenceCostProvider;
  preferNativeFallback?: boolean;
  reference?: SettledCostReference;
  referenceUpdatedAt: number;
  returnFocusId: string;
  dismiss: () => void;
}) {
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const { t, decimal, number } = getI18n();
  const sale = settlement.direction === "sell";
  const amount = (value: string, cash = false) => decimal(value, { minimumFractionDigits: cash ? 2 : 0, maximumFractionDigits: 20 });
  const candidate = referenceCostProvider === "jupiter-price-v3";
  const data = reference && typeof reference === "object" ? reference : undefined;
  const jupiter = candidate && data && "provider" in data && data.provider === referenceCostProvider
    ? data : undefined;
  const legacy = !candidate && data && !("provider" in data) && "solUsd" in data ? data : undefined;
  const [now, setNow] = useState(() => Date.now());
  const exactNative = settlement.nativeCosts === undefined ? undefined : `${amount(settlement.nativeCosts)} SOL`;
  const indicative = jupiter && settlement.nativeCosts !== undefined ? settledJupiterCost(settlement.nativeCosts, jupiter, Math.max(now, referenceUpdatedAt)) : undefined;
  const estimate = settlement.nativeCosts === undefined ? null : settledCostUsdc(settlement.nativeCosts, legacy);
  const legacyCosts = estimate !== null ? "≈ " + number(estimate, { minimumFractionDigits: 2, maximumFractionDigits: 6 }) + " USDC"
    : preferNativeFallback && exactNative ? exactNative : settlement.additional !== null ? "≈ " + amount(settlement.additional, true) + " USDC" : t("investment.costUnknown");
  const indicativeText = (value: NonNullable<NonNullable<typeof indicative>["usd"]>, unit: "USD" | "USDC") =>
    `${value.belowMinimum ? "<" : "≈"} ${decimal(value.amount, { minimumFractionDigits: 2, maximumFractionDigits: 6 })} ${unit}`;
  const costs = candidate
    ? indicative?.usd ? indicativeText(indicative.usd, "USD") : exactNative ?? t("investment.costUnknown")
    : legacyCosts;

  useEffect(() => {
    if (!jupiter) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [jupiter]);

  useEffect(() => {
    const node = dialog.current!;
    const focused = document.activeElement;
    node.showModal();
    return () => {
      node.close();
      const target = document.getElementById(returnFocusId) ?? focused;
      if (target instanceof HTMLElement && target.isConnected) target.focus();
    };
  }, [returnFocusId]);

  return <dialog ref={dialog} className="broker-modal investment-completion" aria-labelledby={heading}
    onCancel={event => { event.preventDefault(); dismiss(); }}>
    <div className="investment-completion__body">
      <IconButton className="investment-completion__close" icon="close" label={t("designSystem.close")} onClick={dismiss} />
      <header>
        <Icon name="check" size={32} />
        <h2 id={heading}>{t(sale ? "investment.saleSuccessTitle" : "investment.successTitle")}</h2>
        <FinancialText>{amount(sale ? settlement.input : settlement.output)} {symbol}</FinancialText>
      </header>
      <KeyValueList items={[
        { label: t(sale ? "investment.received" : "investment.spent"), value: <FinancialText>{amount(sale ? settlement.output : settlement.input, true)} USDC</FinancialText> },
        { label: t(indicative?.usd ? "investment.indicativeAdditionalCosts" : "investment.additionalCosts"),
          value: <FinancialText>{costs}{candidate && !indicative?.usd && exactNative && ` · ${t("investment.indicativeUsdUnavailable")}`}</FinancialText> },
      ]} />
      {exactNative !== undefined && (!candidate || indicative?.usd) && <Disclosure label={t("investment.costDetails")}>
        <FinancialText>{exactNative}</FinancialText>
        {indicative?.usdc && <FinancialText>{indicativeText(indicative.usdc, "USDC")}</FinancialText>}
      </Disclosure>}
      <TransactionSignatureLink signature={signature} cluster="mainnet" label={t("investment.transactionSignature")} />
      <Button fullWidth onClick={() => { dismiss(); router.push("/portfolio"); }}>{t("broker.portfolio.link")}</Button>
      <Button variant="secondary" fullWidth onClick={dismiss}>{t("investment.done")}</Button>
    </div>
  </dialog>;
}
