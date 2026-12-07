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
  const alternative = plan.optionalAlternative;
  return {
    inputAtoms: investment.inputAtoms, outputAtoms: investment.expectedOutputAtoms, minimumOutputAtoms: investment.minimumOutputAtoms,
    expiresAt, display, direction,
    requestedSlippageBps: investment.requestedSlippageBps,
    returnedSlippageBps: investment.returnedSlippageBps,
    priceImpactBps: investment.priceImpactBps,
    priceImpactFavorable: investment.priceImpactFavorable,
    costs: {
      total: direction === "buy" ? cash(plan.totalUsdcBudgetAtoms) : display.output,
      sponsored: terms.sponsorship === "fully-sponsored", additional: estimate(terms.userNativeCostUsdcAtoms),
      additionalSol: decimalAmount(u64(investment.costs.netNativeConsumptionLamports), 9),
      setupSol: decimalAmount(investment.costs.setup.payer === "taker" ? u64(investment.costs.setup.lamports) : BigInt(0), 9),
      networkSol: decimalAmount(u64(investment.costs.netNativeConsumptionLamports) -
        (investment.costs.setup.payer === "taker" ? u64(investment.costs.setup.lamports) : BigInt(0)), 9),
      setup: investment.costs.setup.payer === "taker" ? estimate(terms.accountSetupUsdcAtoms) : "0",
      setupRequired: investment.costs.setup.lamports !== "0",
      network: estimate(terms.additionalNetworkCostUsdcAtoms),
      tradingRate: display.tradingRate,
      alternative: alternative && alternative.expiresAt > at && u64(alternative.inputAtoms) > u64(plan.totalUsdcBudgetAtoms)
        ? { amount: cash(alternative.inputAtoms), expiresAt: Math.min(expiresAt, alternative.expiresAt) } : null,
    },
  };
}

export type InvestmentPresentation = ReturnType<typeof presentInvestment>;
