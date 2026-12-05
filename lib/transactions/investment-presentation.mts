import { decimalAmount, type MintAmountEvidence } from "../xstocks/mint-amounts.mts";
import { u64 } from "./amounts.mts";
import type { InvestmentPlan } from "./investment-plan.mts";
import type { ExactUsdc } from "./investment-costs.mts";
import { validatedInvestmentDisplay } from "./investment-preview.mts";

export function presentInvestment(plan: Exclude<InvestmentPlan, { kind: "unavailable" }>, mint: MintAmountEvidence, at: number) {
  const { investment, terms, expiresAt, direction } = plan;
  const cash = (atoms: string) => decimalAmount(u64(atoms), 6);
  const estimate = (value: ExactUsdc | null) => value === null ? null :
    decimalAmount((BigInt(value.numerator) + BigInt(value.denominator) - BigInt(1)) / BigInt(value.denominator), 6);
  const { expectedUsdcAtomsPerShare: price } = terms;
  const display = validatedInvestmentDisplay({ expiresAt, terms: {
    network: "mainnet", direction, assetMint: mint.mint, assetDecimals: mint.decimals,
    inputAtoms: investment.inputAtoms, expectedOutputAtoms: investment.expectedOutputAtoms,
    minimumOutputAtoms: investment.minimumOutputAtoms, quantityScale: terms.quantityScale,
    effectivePrice: { numerator: price.numerator, denominator: String(BigInt(price.denominator) * BigInt(1_000_000)) },
    costs: { tradingRateBps: terms.tradingFee.rateBps, userPayableAdditionalLamports: investment.costs.netNativeConsumptionLamports },
  } }, mint, at);
  const funding = plan.kind === "funding-required" ? plan.funding : null;
  const alternative = plan.optionalAlternative;
  return {
    inputAtoms: investment.inputAtoms, outputAtoms: investment.expectedOutputAtoms, minimumOutputAtoms: investment.minimumOutputAtoms,
    expiresAt, display, direction,
    requestedSlippageBps: investment.requestedSlippageBps,
    returnedSlippageBps: investment.returnedSlippageBps,
    priceImpactBps: investment.priceImpactBps,
    priceImpactFavorable: investment.priceImpactFavorable,
    costs: {
      budget: cash(plan.totalUsdcBudgetAtoms), invested: display.input,
      preparation: funding ? cash(funding.inputAtoms) : null,
      total: direction === "buy" ? cash(plan.totalUsdcBudgetAtoms) : display.output,
      sponsored: terms.sponsorship === "fully-sponsored", additional: estimate(terms.userNativeCostUsdcAtoms),
      setup: investment.costs.setup.payer === "taker" ? estimate(terms.accountSetupUsdcAtoms) : "0",
      setupRequired: investment.costs.setup.lamports !== "0",
      network: estimate(terms.additionalNetworkCostUsdcAtoms),
      tradingRate: display.tradingRate,
      fundingTradingRate: funding ? decimalAmount(BigInt(funding.costs.tradingFee.rateBps), 4) : null,
      alternative: alternative && alternative.expiresAt > at && u64(alternative.inputAtoms) > u64(plan.totalUsdcBudgetAtoms)
        ? { amount: cash(alternative.inputAtoms), expiresAt: Math.min(expiresAt, alternative.expiresAt) } : null,
    },
  };
}

export type InvestmentPresentation = ReturnType<typeof presentInvestment>;
