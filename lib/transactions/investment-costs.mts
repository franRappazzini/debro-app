import { u64 } from "./amounts.mts";

export type CostPayer = "taker" | "jupiter" | "market-maker";
export type NativeCost = { payer: CostPayer | null; lamports: string };
export type ExactUsdc = { numerator: string; denominator: string }; // USDC atoms

export function investmentCosts(input: {
  signature: NativeCost;
  priority: NativeCost;
  setup: NativeCost;
  temporaryFunding: NativeCost;
  temporaryRefund: NativeCost;
  reportedSetupLamports: string;
  tradingFee: { payer: "taker"; recipient: null; rateBps: number; feeMint: string;
    platformRateBps: number | null; platformAtoms: string | null; totalAtoms: null };
  nativeAvailable: string;
  minimumResidual: string;
}) {
  const { signature, priority, setup, temporaryFunding, temporaryRefund } = input;
  for (const cost of [signature, priority, setup, temporaryFunding, temporaryRefund]) {
    if (u64(cost.lamports) > BigInt(0) && !cost.payer) throw new Error("unverified-cost-payer");
  }
  if (temporaryRefund.payer !== temporaryFunding.payer || u64(temporaryRefund.lamports) > u64(temporaryFunding.lamports)) {
    throw new Error("unverified-temporary-refund");
  }
  const paid = (cost: NativeCost) => cost.payer === "taker" ? u64(cost.lamports) : BigInt(0);
  const upfront = paid(signature) + paid(priority) + paid(setup) + paid(temporaryFunding);
  const net = upfront - paid(temporaryRefund);
  const minimum = u64(input.minimumResidual);
  const available = u64(input.nativeAvailable);
  const withResidual = net + minimum;
  const required = upfront === BigInt(0) ? upfront : upfront > withResidual ? upfront : withResidual;
  const shortfall = required > available ? required - available : BigInt(0);
  const residual = shortfall > BigInt(0) ? null : String(available - net);
  const sponsorship = upfront === BigInt(0) ? "fully-sponsored" :
    [signature, priority, setup, temporaryFunding].some(cost => cost.payer !== "taker" && u64(cost.lamports) > BigInt(0))
      ? "partially-sponsored" : "user-funded";
  return { ...input, upfrontLamports: String(upfront), nativeRequiredLamports: String(required),
    netNativeConsumptionLamports: String(net), additionalLamports: String(shortfall), residualLamports: residual, sponsorship };
}

export type InvestmentCosts = ReturnType<typeof investmentCosts>;

export function usdcEquivalent(lamports: string, rate: ExactUsdc | null): ExactUsdc | null {
  return lamports === "0" ? { numerator: "0", denominator: "1" } : rate && {
    numerator: String(u64(lamports) * u64(rate.numerator)), denominator: rate.denominator,
  };
}
