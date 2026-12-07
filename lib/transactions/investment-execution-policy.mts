import type { InvestmentPlanningPolicy, VerifiedInvestmentOrder } from "./investment-plan.mts";

export const investmentTerms = Object.freeze({
  version: "gecko-mainnet-persistent-v1",
  maximumSlippageBps: 100,
  requoteSlippageBps: 50,
  freshnessMs: 30_000,
} as const satisfies InvestmentPlanningPolicy & { version: string });

// Historical consent identifiers are still checked when recovering submitted operations.
export const historicalCampaignVersion = "gecko-mainnet-d4a-v1";
export const isD4aAuthorization = (version: string | undefined) => version === "gecko-mainnet-d4a-authorization-v2";
export const isD4aManagedSaleAuthorization = (version: string | undefined) => version === "gecko-mainnet-d4a-managed-sale-v1";

export function checkExecutionOrder({ candidate, settlement }: VerifiedInvestmentOrder, maximumSlippageBps: number) {
  if (candidate.verification !== "simulated" || !settlement.balanceEffectCommitment ||
      candidate.returnedSlippageBps > maximumSlippageBps || candidate.nativeOutput ||
      (candidate.profile === "managed-swap-v0" ? !settlement.managed :
        candidate.profile !== "jupiterz-investment-v0" || !settlement.transfer)) {
    throw new Error("unverified-investment-order");
  }
}

// Persisted legs and parent authorization remain readable for historical recovery.
export type InvestmentLeg =
  | { kind: "direct" | "funding"; totalBudgetAtoms: string }
  | { kind: "investment"; totalBudgetAtoms: string; fundingId: string;
      fundingEvidence: { debitAtoms: string; creditLamports: string; slot: string } };

export type ParentInvestmentAuthorization = {
  deadline: number;
  assetMint: string;
  quantityScale: { numerator: string; denominator: string };
  budgetAtoms: string;
  fundingDebitAtoms: string;
  fundingMinimumCreditAtoms: string;
  maximumFundingAtoms: string;
  remainingAtoms: string;
  minimumSharesAtoms: string;
  maximumNativeAtoms: string;
  maximumUpfrontAtoms: string;
  maximumSetupAtoms: string;
  setupPayer: VerifiedInvestmentOrder["candidate"]["costs"]["setup"]["payer"];
  maximumTradingRateBps: number;
  maximumSlippageBps: number;
  maximumPriceImpactBps: number;
};
