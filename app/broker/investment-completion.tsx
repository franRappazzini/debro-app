"use client";

import { useEffect, useId, useRef } from "react";
import { useRouter } from "next/navigation";
import { Button, Disclosure, FinancialText, Icon, IconButton, KeyValueList } from "@/components/ui";
import { getI18n } from "@/lib/i18n/index.mts";
import { settledCostUsdc } from "@/lib/transactions/settled-cost-reference.mts";
import TransactionSignatureLink from "./transaction-signature-link";

export default function InvestmentCompletion({ settlement, signature, symbol, reference, returnFocusId, dismiss }: {
  settlement: { direction: "buy" | "sell"; input: string; output: string; nativeCosts?: string; additional: string | null };
  signature?: unknown;
  symbol: string;
  reference?: { solUsd: number; usdcUsd: number };
  returnFocusId: string;
  dismiss: () => void;
}) {
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const { t, decimal, number } = getI18n();
  const sale = settlement.direction === "sell";
  const amount = (value: string, cash = false) => decimal(value, { minimumFractionDigits: cash ? 2 : 0, maximumFractionDigits: 20 });
  const estimate = settlement.nativeCosts === undefined ? null : settledCostUsdc(settlement.nativeCosts, reference);
  const costs = estimate !== null ? "≈ " + number(estimate, { minimumFractionDigits: 2, maximumFractionDigits: 6 }) + " USDC"
    : settlement.additional !== null ? "≈ " + amount(settlement.additional, true) + " USDC" : t("investment.costUnknown");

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
        { label: t("investment.additionalCosts"), value: <FinancialText>{costs}</FinancialText> },
      ]} />
      {settlement.nativeCosts !== undefined && <Disclosure label={t("investment.costDetails")}>
        <FinancialText>{amount(settlement.nativeCosts)} SOL</FinancialText>
      </Disclosure>}
      <TransactionSignatureLink signature={signature} cluster="mainnet" label={t("investment.transactionSignature")} />
      <Button fullWidth onClick={() => { dismiss(); router.push("/portfolio"); }}>{t("broker.portfolio.link")}</Button>
      <Button variant="secondary" fullWidth onClick={dismiss}>{t("investment.done")}</Button>
    </div>
  </dialog>;
}
