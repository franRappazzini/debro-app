"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui";
import { getI18n } from "@/lib/i18n/index.mts";
import { formatAtoms } from "@/lib/portfolio/funds-view.mts";
import { walletNetworks } from "@/lib/portfolio/networks.mts";
import type { CanaryPlanDiagnostics } from "@/lib/transactions/canary-plan-http.mts";
import { readCanaryReviewDiagnostic } from "@/lib/transactions/canary-review-diagnostics.mts";
import type { ExactUsdc } from "@/lib/transactions/investment-costs.mts";

const currentTime = () => Date.now();

function estimatedUsdc(value: ExactUsdc | null) {
  return value === null ? getI18n().t("investment.estimateUnavailable") :
    formatAtoms(String(BigInt(value.numerator) / BigInt(value.denominator)), 6) + " USDC";
}

export function InvestmentPlanDiagnostics({ wallet, inputAtoms, symbol }: {
  wallet: string; inputAtoms: string | undefined; symbol: string;
}) {
  const { t } = getI18n();
  const [observation, setObservation] = useState<{ result: CanaryPlanDiagnostics; deadline?: number }>();
  const [failure, setFailure] = useState<string>();
  const [pending, setPending] = useState(false);
  const [expired, setExpired] = useState(false);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  const result = observation?.result;
  const deadline = observation?.deadline;
  useEffect(() => {
    if (deadline === undefined) return;
    const timeout = setTimeout(() => setExpired(true), Math.max(0, deadline - currentTime()));
    return () => clearTimeout(timeout);
  }, [deadline]);

  async function inspect() {
    if (!inputAtoms || active.current) return;
    const controller = new AbortController();
    active.current = controller;
    const beganAt = currentTime();
    setPending(true);
    setFailure(undefined);
    setObservation(undefined);
    setExpired(false);
    try {
      const response = await fetch("/api/trading/canary-plan", {
        method: "POST", cache: "no-store", credentials: "same-origin", signal: controller.signal,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ assetId: "aaplx", wallet, inputAtoms }),
      });
      const body = await response.json();
      if (controller.signal.aborted) return;
      if (response.ok) {
        const result: CanaryPlanDiagnostics = body;
        const deadline = result.terms && Math.min(result.terms.expiresAt, beganAt + result.terms.expiresAt - result.presentedAt);
        setExpired(deadline !== null && currentTime() >= deadline);
        setObservation({ result, deadline: deadline ?? undefined });
      }
      else setFailure(readCanaryReviewDiagnostic(body?.diagnostic)?.code ??
        t(response.status === 401 ? "investment.sessionExpired" : "investment.orderUnavailable"));
    } catch {
      if (!controller.signal.aborted) setFailure(t("investment.orderUnavailable"));
    } finally {
      if (!controller.signal.aborted) {
        active.current = null;
        setPending(false);
      }
    }
  }

  const terms = result?.terms;
  const shares = (atoms: string) => {
    const scaled = BigInt(atoms) * BigInt(terms!.quantityScale.numerator) * BigInt(100_000_000) /
      BigInt(terms!.quantityScale.denominator);
    return formatAtoms(String(scaled), 8) + " " + symbol;
  };
  const usdc = (atoms: string) => formatAtoms(atoms, 6) + " USDC";
  const slippage = (requested: number | null, returned: number | null) =>
    [requested === null ? t("investment.planAutomatic") : requested + " bps", returned === null ? "—" : returned + " bps"].join(" → ");
  const route = (hops: NonNullable<CanaryPlanDiagnostics["terms"]>["route"]) =>
    hops.map(({ label, bps }) => bps === null ? label : label + " " + bps / 100 + "%").join(" · ");
  const cost = (part: { lamports: string; payer: string | null }) => part.lamports + " lamports / " + (part.payer ?? "—");
  const rows = terms && [
    [t("investment.planRoute"), terms.router + " / " + terms.profile],
    [t("investment.planRouteHops"), route(terms.route)],
    [t("investment.planSlippage"), slippage(terms.requestedSlippageBps, terms.returnedSlippageBps)],
    [t("investment.planPurchase"), usdc(terms.investmentUsdcAtoms)],
    [t("investment.estimatedShares"), shares(terms.expectedOutputAtoms)],
    [t("investment.minimumShares"), shares(terms.minimumOutputAtoms)],
    ...(terms.simulatedOutputAtoms !== null ? [[t("investment.planSimulatedOutput"), shares(terms.simulatedOutputAtoms)]] : []),
    [t("investment.tradingCosts"), terms.tradingFee.rateBps + " bps"],
    [t("investment.planPlatformRate"), terms.tradingFee.platformRateBps === null ? t("investment.estimateUnavailable")
      : terms.tradingFee.platformRateBps + " bps"],
    [t("investment.planPlatformCost"), terms.tradingFee.platformAtoms !== null && terms.tradingFee.feeMint === walletNetworks.mainnet.usdcMint
      ? usdc(terms.tradingFee.platformAtoms) : t("investment.estimateUnavailable")],
    [t("investment.planSetup"), estimatedUsdc(terms.accountSetupUsdcAtoms)],
    [t("investment.planSetupPayer"), terms.accountSetupPayer ?? "—"],
    [t("investment.planNetwork"), estimatedUsdc(terms.additionalNetworkCostUsdcAtoms)],
    [t("investment.planSignatureCost"), cost(terms.nativeCosts.signature)],
    [t("investment.planPriorityCost"), cost(terms.nativeCosts.priority)],
    [t("investment.planSetupCost"), cost(terms.nativeCosts.setup)],
    [t("investment.planRequiredNative"), terms.nativeCosts.requiredLamports + " lamports"],
    [t("investment.planFunding"), usdc(terms.fundingConversionUsdcAtoms)],
    ...(terms.fundingVerification ? [[t("investment.planFundingStatus"), terms.fundingRouter + " / " + terms.fundingVerification + " / " + terms.fundingTradingFeeBps + " bps"]] : []),
    [t("investment.planResidual"), estimatedUsdc(terms.residualNetworkReserveUsdcAtoms)],
    [t("investment.planSponsorship"), terms.sponsorship],
    [t("investment.planVerification"), terms.verification],
    [t("investment.planExpiry"), new Date(terms.expiresAt).toISOString()],
    [t("investment.planValuation"), terms.valuationSource ?? t("investment.estimateUnavailable")],
  ];
  return <details className="ds-ticket__message">
    <summary>{t("investment.planDiagnostics")}</summary>
    <Button variant="secondary" size="sm" disabled={!inputAtoms || pending} loading={pending} onClick={() => void inspect()}>
      {t("investment.planInspect")}
    </Button>
    {failure && <p role="status">{failure}</p>}
    {result && <div style={{ overflowWrap: "anywhere" }}>
      <p role="status">{result.classification} {expired && t("investment.expired")}{"reason" in result && " / " + result.reason}</p>
      <dl>
        <div className="flex justify-between gap-2"><dt>{t("investment.planBudget")}</dt><dd>{usdc(result.totalUsdcBudgetAtoms)}</dd></div>
        {!expired && rows?.map(([label, value]) => (
          <div key={label} className="flex justify-between gap-2"><dt>{label}</dt><dd className="text-right">{value}</dd></div>
        ))}
      </dl>
      {result.attempts.length > 0 && <ul aria-label={t("investment.planAttempts")}>{result.attempts.map((attempt, index) => (
        <li key={index}><code>{[attempt.stage, attempt.router, attempt.result,
          slippage(attempt.requestedSlippageBps, attempt.returnedSlippageBps), route(attempt.route), attempt.diagnostic?.code,
          attempt.diagnostic?.phase, attempt.diagnostic?.reason, attempt.diagnostic?.profileReason].filter(Boolean).join(" / ")}</code></li>
      ))}</ul>}
    </div>}
  </details>;
}
