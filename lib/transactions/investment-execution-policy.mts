import { u64 } from "./amounts.mts";
import type { InvestmentPlanningPolicy, VerifiedInvestmentOrder } from "./investment-plan.mts";

export type InvestmentExecutionPolicy = InvestmentPlanningPolicy & {
  version: string;
  approved: boolean;
  allowManaged: boolean;
  allowFunding: boolean;
  maximumOrders: number;
  maximumAuthorizationMs: number;
  maximumQuotedVolumeUsdcAtoms: string;
  saleRequiresCampaignPurchase: boolean;
  maximumUserNativeLamports: string;
  maximumCampaignUserNativeLamports: string;
};

export const proposedInvestmentPolicy: Readonly<InvestmentExecutionPolicy> = Object.freeze({
  version: "gecko-mainnet-draft-3",
  approved: false,
  allowManaged: true,
  allowFunding: true,
  maximumOrders: 3,
  maximumAuthorizationMs: 30 * 60_000,
  maximumBuyAtoms: "10000000",
  maximumSellOutputAtoms: "12000000",
  maximumQuotedVolumeUsdcAtoms: "22000000",
  saleRequiresCampaignPurchase: true,
  maximumSlippageBps: 100,
  requoteSlippageBps: 50,
  maximumPriceImpactBps: 150,
  maximumTradingRateBps: 125,
  maximumNetworkLamports: 18_000,
  maximumRentLamports: 1_559_560,
  maximumUserNativeLamports: "1577560",
  maximumCampaignUserNativeLamports: "3155120",
  fundingCapAtoms: "250000",
  fundingMarginCapLamports: "50000",
  freshnessMs: 30_000,
});

export type InvestmentLeg =
  | { kind: "direct" | "funding"; totalBudgetAtoms: string }
  | { kind: "investment"; totalBudgetAtoms: string; fundingId: string };

export function checkExecutionOrder(policy: InvestmentExecutionPolicy, { candidate, settlement }: VerifiedInvestmentOrder, leg: InvestmentLeg) {
  if (!policy.approved || candidate.verification !== "simulated" || !settlement.balanceEffectCommitment ||
      candidate.returnedSlippageBps > policy.maximumSlippageBps ||
      candidate.costs.tradingFee.rateBps > policy.maximumTradingRateBps ||
      u64(settlement.feeLamports) > BigInt(policy.maximumNetworkLamports) ||
      u64(candidate.costs.setup.lamports) > BigInt(policy.maximumRentLamports) ||
      u64(candidate.costs.netNativeConsumptionLamports) > u64(policy.maximumUserNativeLamports) ||
      candidate.profile === "managed-swap-v0" && (!policy.allowManaged || !settlement.managed) ||
      (leg.kind === "funding" ? !policy.allowFunding || candidate.profile !== "jupiterz-native-funding-v0" ||
        !candidate.nativeOutput || candidate.costs.sponsorship !== "fully-sponsored" ||
        u64(candidate.inputAtoms) > u64(policy.fundingCapAtoms) : candidate.nativeOutput) ||
      u64(leg.totalBudgetAtoms) > u64(policy.maximumBuyAtoms)) {
    throw new Error("investment-execution-policy");
  }
}
