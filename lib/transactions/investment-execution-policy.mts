import { u64 } from "./amounts.mts";
import { verifiedAssets } from "../market-data/verified-assets.mts";
import { walletNetworks } from "../portfolio/networks.mts";
import type { InvestmentPlanningPolicy, VerifiedInvestmentOrder } from "./investment-plan.mts";

export type InvestmentExecutionPolicy = InvestmentPlanningPolicy & {
  version: string;
  approved: boolean;
  allowManaged: boolean;
  allowFunding: boolean;
  allowBoundedContinuation: boolean;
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
  allowBoundedContinuation: true,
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

export const d4aInvestmentPolicy = Object.freeze({
  version: "gecko-mainnet-d4a-v1",
  approved: true,
  allowManaged: true,
  allowFunding: false,
  allowBoundedContinuation: false,
  maximumOrders: 2,
  maximumAuthorizationMs: 30 * 60_000,
  exactBuyAtoms: "1000000",
  maximumBuyAtoms: "1000000",
  maximumSellOutputAtoms: "2000000",
  maximumQuotedVolumeUsdcAtoms: "3000000",
  saleRequiresCampaignPurchase: true,
  requireFixedSaleOutput: true,
  maximumSlippageBps: 100,
  requoteSlippageBps: 50,
  maximumPriceImpactBps: 150,
  maximumTradingRateBps: 125,
  maximumNetworkLamports: 18_000,
  maximumRentLamports: 1_559_560,
  maximumUserNativeLamports: "1577560",
  maximumCampaignUserNativeLamports: "3155120",
  fundingCapAtoms: "0",
  fundingMarginCapLamports: "0",
  freshnessMs: 30_000,
} as const satisfies InvestmentExecutionPolicy);

const aaplxMint = verifiedAssets.find(asset => asset.assetId === "aaplx")!.mint;
const usdcMint = walletNetworks.mainnet.usdcMint;

export type InvestmentLeg =
  | { kind: "direct" | "funding"; totalBudgetAtoms: string }
  | { kind: "investment"; totalBudgetAtoms: string; fundingId: string;
      fundingEvidence: { debitAtoms: string; creditLamports: string; slot: string } };

export function checkExecutionOrder(policy: InvestmentExecutionPolicy, { candidate, settlement }: VerifiedInvestmentOrder,
  leg: InvestmentLeg, maximumSlippageBps = policy.maximumSlippageBps) {
  const buy = candidate.inputMint === usdcMint;
  if (policy.exactBuyAtoms !== undefined && (leg.kind !== "direct" ||
      (buy ? candidate.outputMint !== aaplxMint || candidate.inputAtoms !== policy.exactBuyAtoms :
        candidate.inputMint !== aaplxMint || candidate.outputMint !== usdcMint))) {
    throw new Error("investment-execution-policy");
  }
  if (!buy && policy.requireFixedSaleOutput && (candidate.profile !== "jupiterz-investment-v0" ||
      !settlement.transfer || settlement.managed || candidate.simulatedOutputAtoms !== candidate.expectedOutputAtoms ||
      u64(candidate.expectedOutputAtoms) > u64(policy.maximumSellOutputAtoms))) {
    throw new Error("investment-execution-policy");
  }
  if (!policy.approved || candidate.verification !== "simulated" || !settlement.balanceEffectCommitment ||
      candidate.returnedSlippageBps > maximumSlippageBps ||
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

export function withinInvestmentAuthorization(parent: ParentInvestmentAuthorization, child: {
  assetMint: string; quantityScale: ParentInvestmentAuthorization["quantityScale"];
  inputAtoms: string; minimumOutputAtoms: string; returnedSlippageBps: number; costs: VerifiedInvestmentOrder["candidate"]["costs"];
}, at: number) {
  return at < parent.deadline && child.assetMint === parent.assetMint &&
    child.quantityScale.numerator === parent.quantityScale.numerator &&
    child.quantityScale.denominator === parent.quantityScale.denominator &&
    child.inputAtoms === parent.remainingAtoms && u64(child.minimumOutputAtoms) >= u64(parent.minimumSharesAtoms) &&
    u64(child.costs.netNativeConsumptionLamports) <= u64(parent.maximumNativeAtoms) &&
    u64(child.costs.upfrontLamports) <= u64(parent.maximumUpfrontAtoms) &&
    child.costs.setup.payer === parent.setupPayer &&
    u64(child.costs.setup.lamports) <= u64(parent.maximumSetupAtoms) &&
    child.costs.tradingFee.rateBps <= parent.maximumTradingRateBps &&
    child.returnedSlippageBps <= parent.maximumSlippageBps;
}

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
