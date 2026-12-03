import { address, type createSolanaRpc, type Slot, type TransactionMessageBytesBase64 } from "@solana/kit";
import { walletNetworks } from "../portfolio/networks.mts";
import { mintQuantityRatio } from "../xstocks/mint-amounts.mts";
import { integer, u64 } from "./amounts.mts";
import { type CanaryReviewDiagnostic, CanaryReviewFailure, canaryReviewFailure } from "./canary-review-diagnostics.mts";
import { investmentCosts, usdcEquivalent, type ExactUsdc, type InvestmentCosts, type NativeCost } from "./investment-costs.mts";
import { jupiterExpiry, jupiterNetworkCosts, jupiterRequestId, normalizeJupiterAmounts, type JupiterQuoteRequest } from "./jupiter-contract.mts";
import { SOL_FEE_MINT } from "./jupiter-economics.mts";
import { inspectJupiterDiagnosticOrder, type TradeMint } from "./jupiter-order-inspection.mts";
import type { createJupiterDiagnosticOrderGet } from "./jupiter-quote-transport.mts";
import type { SimulationRpc } from "./jupiter-simulation.mts";
import { decodeV0Transaction } from "./wire.mts";
import type { CanaryBalance, canaryPolicy } from "./mainnet-canary.mts";

const network = walletNetworks.mainnet;
const usdc = { mint: network.usdcMint, tokenProgram: network.usdcProgram, decimals: network.usdcDecimals };
const native = { mint: SOL_FEE_MINT, tokenProgram: network.usdcProgram, decimals: 9 };
const maxFundingAtoms = BigInt(250_000);
const maxMarginLamports = BigInt(50_000);
// Observation limit for unsigned Metis diagnostics and indicative SOL valuation.
// The execution policy remains zero slippage. Metis never becomes a candidate here.
const maximumIndicativeSlippageBps = 100;
const zero = BigInt(0);
const noCost: NativeCost = Object.freeze({ payer: null, lamports: "0" });
const disabled = { eligibleForExecution: false } as const;

type Rpc = Parameters<typeof inspectJupiterDiagnosticOrder>[0]["rpc"] & SimulationRpc & Pick<ReturnType<typeof createSolanaRpc>, "getFeeForMessage">;
type Router = "jupiterz" | "metis" | "dflow" | "okx" | "unknown";
type RouteAttempt = { router: Router | null; stage: "investment" | "funding" | "requote" | "alternative" | "valuation";
  result: "verified" | "conditional" | "unsupported-router" | "rejected";
  diagnostic?: CanaryReviewDiagnostic };
type Candidate = {
  profile: "jupiterz-investment-v0" | "jupiterz-native-funding-v0";
  verification: "simulated" | "conditional";
  inputMint: string;
  outputMint: string;
  inputAtoms: string;
  expectedOutputAtoms: string;
  minimumOutputAtoms: string;
  costs: InvestmentCosts;
  observedAt: number;
  expiresAt: number;
  rpcSlot: string;
  messageCommitment: string;
  balanceEffectCommitment: string | null;
  blockhashSlot: string;
  providerLastValidBlockHeight: string | null;
  nativeOutput: boolean;
  eligibleForExecution: false;
};
type Presentation = {
  amountAtoms: string;
  usdcAmountAtoms: string;
  expectedUsdcAtomsPerShare: ExactUsdc;
  expectedOutputAtoms: string;
  minimumOutputAtoms: string;
  quantityScale: { numerator: string; denominator: string };
  accountSetupUsdcAtoms: ExactUsdc | null;
  additionalNetworkFundingUsdcAtoms: ExactUsdc | null;
  additionalNetworkCostUsdcAtoms: ExactUsdc | null;
  userNativeCostUsdcAtoms: ExactUsdc | null;
  residualNetworkReserveUsdcAtoms: ExactUsdc | null;
  valuationSource: "sol-usdc-indicative-quote" | "simulated-funding-order" | null;
  tradingFee: InvestmentCosts["tradingFee"];
  sponsorship: InvestmentCosts["sponsorship"];
  fundingConversionRequired: boolean;
};
type Alternative = { inputAtoms: string; expectedOutputAtoms: string; minimumOutputAtoms: string; expiresAt: number };
type UnavailableReason = "invalid-budget" | "insufficient-balance" | "stale-evidence" | "native-balance-unverified" |
  "rate-limited" | "no-supported-route" | "sell-requires-existing-funds" | "funding-unavailable" |
  "insufficient-funding-output" | "investment-requote-unavailable";

export type InvestmentPlan = typeof disabled & { totalUsdcBudgetAtoms: string; direction: "buy" | "sell"; attempts: RouteAttempt[]; optionalAlternative: Alternative | null } & (
  | { kind: "direct-sponsored" | "direct-user-funded"; investment: Candidate & { verification: "simulated" }; terms: Presentation; expiresAt: number }
  | { kind: "funding-required"; investment: Candidate & { verification: "conditional" };
      funding: Candidate & { verification: "simulated" }; marginLamports: string; projectedResidualLamports: string; terms: Presentation; expiresAt: number }
  | { kind: "unavailable"; reason: UnavailableReason }
);

function router(value: unknown): Router {
  return value === "jupiterz" || value === "metis" || value === "dflow" || value === "okx" ? value : "unknown";
}

function prefer(a: Candidate, b: Candidate) {
  // Compare the protected net output at identical input before using native
  // costs as tie breakers. An indicative valuation never ranks a candidate.
  for (const [left, right] of [
    [u64(a.minimumOutputAtoms), u64(b.minimumOutputAtoms)],
    [u64(a.expectedOutputAtoms), u64(b.expectedOutputAtoms)],
    [u64(b.costs.netNativeConsumptionLamports), u64(a.costs.netNativeConsumptionLamports)],
    [u64(b.costs.nativeRequiredLamports), u64(a.costs.nativeRequiredLamports)],
  ]) {
    if (left !== right) return left > right ? a : b;
  }
  return a;
}

function fundingMargin(shortfall: bigint) {
  const margin = (shortfall + BigInt(49)) / BigInt(50);
  return margin < maxMarginLamports ? margin : maxMarginLamports;
}

export async function planCanaryInvestment({ balance, direction, inputAtoms, alternativeInputAtoms, asset, rpc, orderGet, now, policy }: {
  balance: CanaryBalance; direction: "buy" | "sell"; inputAtoms: string; alternativeInputAtoms?: string;
  asset: TradeMint; rpc: Rpc; orderGet: ReturnType<typeof createJupiterDiagnosticOrderGet>;
  now: () => number; policy: typeof canaryPolicy;
}): Promise<InvestmentPlan> {
  if (typeof window !== "undefined") throw new Error("canary-server-only");
  const attempts: RouteAttempt[] = [];
  let alternative: Candidate | null = null;
  const shared = () => ({ ...disabled, direction, totalUsdcBudgetAtoms: direction === "buy" ? inputAtoms : "0", attempts,
    optionalAlternative: alternative && freshCandidate(alternative) ? { inputAtoms: alternative.inputAtoms,
      expectedOutputAtoms: alternative.expectedOutputAtoms, minimumOutputAtoms: alternative.minimumOutputAtoms,
      expiresAt: alternative.expiresAt } : null });
  const unavailable = (reason: UnavailableReason) => ({ ...shared(), kind: "unavailable", reason } as const);
  const fresh = () => now() >= balance.observedAt && now() < balance.expiresAt;
  if (!fresh()) return unavailable("stale-evidence");
  const budget = u64(inputAtoms);
  if (!budget || direction === "buy" && budget > u64(policy.maximumBuyAtoms)) return unavailable("invalid-budget");
  if (budget > u64((direction === "buy" ? balance.usdc : balance.xstock).availableAtoms)) {
    return unavailable("insufficient-balance");
  }

  const balanceSlot = u64(balance.slot) as Slot;
  const abortSignal = AbortSignal.timeout(6_000);
  let nativeBalance: bigint;
  let nativeSlot: Slot;
  let minimumResidual: bigint;
  try {
    const [accounts, minimum] = await Promise.all([
      rpc.getMultipleAccounts([address(balance.wallet)],
        { encoding: "base64", commitment: "finalized", minContextSlot: balanceSlot }).send({ abortSignal }),
      rpc.getMinimumBalanceForRentExemption(zero, { commitment: "confirmed" }).send({ abortSignal }),
    ]);
    const [account] = accounts.value;
    if (accounts.context.slot < balanceSlot || accounts.value.length !== 1 ||
        (account !== null && (account.owner !== "11111111111111111111111111111111" ||
          account.executable !== false || account.data[0] !== "" || account.data[1] !== "base64" || account.space != null && account.space !== zero))) {
      return unavailable("native-balance-unverified");
    }
    nativeSlot = accounts.context.slot;
    nativeBalance = account === null ? zero : u64(String(account.lamports));
    minimumResidual = u64(String(minimum));
    if (!minimumResidual) return unavailable("native-balance-unverified");
  } catch {
    return unavailable("native-balance-unverified");
  }

  const [input, output] = direction === "buy" ? [usdc, asset] : [asset, usdc];
  let rateLimited = false;
  function freshCandidate(candidate: Candidate) {
    return fresh() && now() >= candidate.observedAt && now() < candidate.expiresAt;
  }

  async function get(request: JupiterQuoteRequest, withTaker: boolean, only?: "jupiterz") {
    if (rateLimited || !fresh()) return null;
    const observedAt = now();
    const response = await orderGet(request, withTaker, only).catch(() => ({ kind: "provider-failure" } as const));
    if (response.kind === "rate-limited") rateLimited = true;
    if (response.kind !== "response") {
      const codes = { "rate-limited": "jupiter_rate_limited", "missing-credentials": "jupiter_missing_credentials",
        timeout: "jupiter_timeout", "provider-failure": "jupiter_provider_failure", "malformed-response": "jupiter_malformed_response" } as const;
      throw new CanaryReviewFailure(codes[response.kind], { metadata: { httpStatus: "status" in response ? response.status : undefined } });
    }
    if (response.status !== 200) throw new CanaryReviewFailure("jupiter_http_rejection", { metadata: { httpStatus: response.status } });
    const raw = response.body;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new CanaryReviewFailure("jupiter_malformed_response");
    return { raw: raw as Record<string, unknown>, observedAt };
  }

  async function inspect(inMint: TradeMint, outMint: TradeMint, atoms: bigint, stage: RouteAttempt["stage"], only?: "jupiterz") {
    const request = { inputMint: inMint.mint, outputMint: outMint.mint, inputAtoms: String(atoms) };
    let selected: Router | null = null;
    try {
      const response = await get(request, true, only);
      if (!response) return null;
      const { raw, observedAt } = response;
      selected = router(raw.router);
      const metisDiagnostic = selected === "metis" && !only && direction === "buy";
      if (selected !== "jupiterz" && !metisDiagnostic) {
        attempts.push({ router: selected, stage, result: "unsupported-router" });
        return null;
      }
      if (raw.errorCode != null || raw.error != null || raw.errorMessage != null) throw new CanaryReviewFailure("jupiter_order_unavailable");
      if (typeof raw.transaction !== "string" || !raw.transaction) throw new CanaryReviewFailure("jupiter_missing_transaction");
      jupiterRequestId(raw.requestId);
      const amounts = normalizeJupiterAmounts(raw);
      const feeBps = integer(raw.feeBps, 0, policy.maximumTradingRateBps);
      if (typeof raw.priceImpact !== "number" || !Number.isFinite(raw.priceImpact)) throw new CanaryReviewFailure("policy_price_impact_invalid");
      if (Math.ceil(Math.abs(raw.priceImpact) * 100) > policy.maximumPriceImpactBps) throw new CanaryReviewFailure("policy_price_impact");
      const slippage = integer(raw.slippageBps, 0, 10_000);
      if (slippage > (metisDiagnostic ? maximumIndicativeSlippageBps : policy.maximumSlippageBps)) {
        throw new CanaryReviewFailure("policy_slippage");
      }
      if (!metisDiagnostic && amounts.outputAtoms !== amounts.minimumOutputAtoms) throw new CanaryReviewFailure("policy_minimum_output");
      if (direction === "sell" && u64(amounts.outputAtoms) > u64(policy.maximumSettledVolumeUsdcAtoms) -
        u64(policy.campaignCapitalAtoms)) throw new CanaryReviewFailure("policy_sell_volume");

      const inspected = await inspectJupiterDiagnosticOrder({ rpc, simulationRpc: metisDiagnostic ? undefined : rpc, raw, request,
        taker: balance.wallet, input: inMint, output: outMint, observedAt, now, planning: true });
      if ("phase" in inspected) throw new CanaryReviewFailure("inspection_failed", { phase: inspected.phase, reason: inspected.reason });
      if (metisDiagnostic) {
        attempts.push({ router: selected, stage, result: "unsupported-router",
          diagnostic: { code: "simulation_profile",
            profileReason: "unsupported" in inspected ? inspected.unsupported[0] ?? "unverified-swap-data-and-cpi" : "unreviewed-simulation-profile" } });
        return null;
      }
      if (!("providerExpiresAt" in inspected) || !inspected.providerExpiresAt || !inspected.simulation ||
        !("blockhashSlot" in inspected) || u64(inspected.blockhashSlot) < balanceSlot) throw new CanaryReviewFailure("simulation_evidence");
      const sim = inspected.simulation;
      if (sim.status === "not-attempted") throw new CanaryReviewFailure("simulation_profile", { profileReason: sim.profileReason ?? undefined });
      if (sim.status === "simulation-error" && "error" in sim) {
        const error = sim.error;
        throw new CanaryReviewFailure("simulation_rpc_error", { phase: sim.phase,
          reason: typeof error === "string" ? error : "cause" in error ? error.cause : "instruction-error",
          metadata: { insufficientLamports: Number(sim.insufficientLamports),
            instructionIndex: typeof error === "object" ? Number(error.instructionIndex) : undefined,
            programErrorCode: typeof error === "object" && "customCode" in error ? Number(error.customCode) : undefined } });
      }
      if ((sim.status !== "verified" || !("effects" in sim) || !sim.effects.balanceEffectCommitment) &&
          (sim.status !== "requires-funding" || !("available" in sim))) {
        throw new CanaryReviewFailure("simulation_evidence", { phase: "phase" in sim ? sim.phase : undefined,
          reason: "reason" in sim ? sim.reason : undefined });
      }
      if (sim.slot == null || u64(sim.slot) < nativeSlot) throw new CanaryReviewFailure("balance_accounts");
      const verified = "effects" in sim ? sim.effects : null;
      const startsWith = "available" in sim ? sim.available : sim.effects.takerSolLamportsBefore;
      const startsWithInput = "available" in sim ? sim.inputAtomsBefore : sim.effects.inputAtomsBefore;
      if (u64(startsWith) !== nativeBalance || startsWithInput !== (inMint.mint === usdc.mint ? balance.usdc : balance.xstock).atoms ||
          ("residual" in sim && u64(sim.residual) !== minimumResidual)) throw new CanaryReviewFailure("balance_accounts");
      const mint = balance.xstock.mint;
      if (stage !== "funding" && !inspected.mints.some(row => row.mint === mint.mint && row.multiplier === mint.multiplier)) {
        throw new CanaryReviewFailure("mint_scale_changed");
      }
      const metadata = jupiterNetworkCosts(raw);
      const fee = BigInt(metadata.signature.lamports!) + BigInt(metadata.priority.lamports!);
      if (fee > BigInt(policy.maximumSponsorNetworkLamports)) throw new CanaryReviewFailure("policy_network_fee");
      if ("available" in sim) {
        const message = Buffer.from(decodeV0Transaction(raw.transaction).messageBytes).toString("base64") as TransactionMessageBytesBase64;
        const networkFee = await rpc.getFeeForMessage(message, { commitment: "confirmed", minContextSlot: u64(sim.slot) as Slot })
          .send({ abortSignal: AbortSignal.timeout(5_000) });
        if (u64(String(networkFee.context.slot)) < u64(sim.slot) || networkFee.value !== fee) {
          throw new CanaryReviewFailure("simulation_evidence", { reason: "unexpected-network-fee" });
        }
      }
      const rent = "rent" in sim ? sim.rent : sim.effects.ata.rentLamports;
      if (u64(rent) > BigInt(policy.maximumRentLamports)) throw new CanaryReviewFailure("policy_rent");
      const setupPayer = rent === "0" ? null : raw.rentFeePayer === balance.wallet ? "taker" : "jupiter";
      const temporaryFunding = verified?.temporaryFunding;
      const temporaryRefund = verified?.temporaryRefund;
      if (verified && (temporaryFunding === undefined || temporaryRefund === undefined)) throw new CanaryReviewFailure("simulation_evidence");
      const platform = raw.platformFee && typeof raw.platformFee === "object" ? raw.platformFee : null;
      const costs = investmentCosts({
        signature: { payer: "market-maker", lamports: String(metadata.signature.lamports!) },
        priority: { payer: "market-maker", lamports: String(metadata.priority.lamports!) },
        setup: { payer: setupPayer, lamports: rent },
        // The conditional static investment profile has no temporary account instructions.
        temporaryFunding: temporaryFunding && temporaryFunding !== "0" ? { payer: "market-maker", lamports: temporaryFunding } : noCost,
        temporaryRefund: temporaryRefund && temporaryRefund !== "0" ? { payer: "market-maker", lamports: temporaryRefund } : noCost,
        reportedSetupLamports: String(metadata.rent.lamports!),
        tradingFee: { payer: "taker", recipient: null, rateBps: feeBps, feeMint: String(raw.feeMint),
          platformRateBps: platform && "feeBps" in platform ? integer(platform.feeBps, 0, feeBps) : null,
          platformAtoms: platform && "amount" in platform && platform.amount != null ? String(u64(platform.amount)) : null,
          totalAtoms: null },
        nativeAvailable: startsWith, minimumResidual: String(minimumResidual),
      });
      const expiresAt = Math.min(balance.expiresAt, inspected.providerExpiresAt, inspected.mintEvidenceValidUntil,
        observedAt + policy.freshnessMs);
      const candidate: Candidate = { ...disabled, profile: stage === "funding" ? "jupiterz-native-funding-v0" : "jupiterz-investment-v0",
        verification: verified ? "simulated" : "conditional",
        inputMint: request.inputMint, outputMint: request.outputMint, inputAtoms: request.inputAtoms,
        expectedOutputAtoms: amounts.outputAtoms, minimumOutputAtoms: amounts.minimumOutputAtoms,
        costs, nativeOutput: verified?.nativeOutput === true, observedAt, expiresAt, rpcSlot: sim.slot,
        messageCommitment: inspected.messageCommitment, balanceEffectCommitment: verified?.balanceEffectCommitment ?? null,
        blockhashSlot: inspected.blockhashSlot, providerLastValidBlockHeight: inspected.providerLastValidBlockHeight };
      if (!freshCandidate(candidate)) throw new CanaryReviewFailure("order_expired");
      attempts.push({ router: selected, stage, result: verified ? "verified" : "conditional" });
      return candidate;
    } catch (error) {
      attempts.push({ router: selected, stage, result: "rejected",
        diagnostic: canaryReviewFailure(error, "unexpected_review_failure") });
      return null;
    }
  }

  async function investment(atoms: bigint, stage: "investment" | "requote") {
    const first = await inspect(input, output, atoms, stage);
    if (first?.costs.sponsorship === "fully-sponsored") return first;
    const other = await inspect(input, output, atoms, stage, "jupiterz");
    const candidates = [first, other].filter((candidate): candidate is Candidate => candidate !== null && freshCandidate(candidate));
    return candidates.length === 2 ? prefer(candidates[0], candidates[1]) : candidates[0] ?? null;
  }

  async function valuation(lamports: string) {
    let selected: Router | null = null;
    try {
      const response = await get({ inputMint: native.mint, outputMint: usdc.mint, inputAtoms: lamports }, false);
      if (!response) return null;
      const { raw, observedAt } = response;
      selected = router(raw.router);
      const quote = normalizeJupiterAmounts(raw);
      const slippage = integer(raw.slippageBps, 0, maximumIndicativeSlippageBps);
      const expiresAt = Math.min(observedAt + policy.freshnessMs,
        raw.expireAt == null ? Infinity : jupiterExpiry(raw.expireAt, selected));
      if (raw.transaction !== null || raw.taker != null || raw.swapMode !== "ExactIn" ||
          raw.errorCode != null || raw.error != null || raw.errorMessage != null ||
          selected !== "metis" && selected !== "jupiterz" || quote.inputMint !== native.mint ||
          quote.outputMint !== usdc.mint || quote.inputAtoms !== lamports || !u64(quote.minimumOutputAtoms) ||
          raw.referralAccount != null || raw.referralFee != null || raw.payer != null ||
          u64(quote.minimumOutputAtoms) < u64(quote.outputAtoms) * BigInt(10_000 - slippage) / BigInt(10_000) ||
          typeof raw.priceImpact !== "number" || !Number.isFinite(raw.priceImpact) ||
          Math.ceil(Math.abs(raw.priceImpact) * 100) > policy.maximumPriceImpactBps ||
          !fresh() || now() < observedAt || now() >= expiresAt) {
        throw new CanaryReviewFailure("valuation_reference_unavailable");
      }
      return { rate: { numerator: quote.minimumOutputAtoms, denominator: quote.inputAtoms }, expiresAt };
    } catch (error) {
      attempts.push({ router: selected, stage: "valuation", result: "rejected",
        diagnostic: canaryReviewFailure(error, "valuation_reference_unavailable") });
      return null;
    }
  }

  function terms(order: Candidate, funding: Candidate | null, residual: string | null, rateReference?: ExactUsdc): Presentation {
    const checkedAt = now();
    const scale = mintQuantityRatio("1", balance.xstock.mint, checkedAt);
    const shares = mintQuantityRatio(direction === "buy" ? order.expectedOutputAtoms : order.inputAtoms,
      balance.xstock.mint, checkedAt);
    const cash = direction === "buy" ? order.inputAtoms : order.expectedOutputAtoms;
    const cashSpent = u64(cash) + (funding ? u64(funding.inputAtoms) : zero);
    const rate = funding ? { numerator: funding.inputAtoms, denominator: funding.minimumOutputAtoms } : rateReference ?? null;
    const userNative = u64(order.costs.netNativeConsumptionLamports);
    const userSetup = order.costs.setup.payer === "taker" ? u64(order.costs.setup.lamports) : zero;
    return { amountAtoms: order.inputAtoms, usdcAmountAtoms: cash, expectedOutputAtoms: order.expectedOutputAtoms,
      minimumOutputAtoms: order.minimumOutputAtoms,
      expectedUsdcAtomsPerShare: { numerator: String(cashSpent * shares.denominator), denominator: String(shares.numerator) },
      quantityScale: { numerator: String(scale.numerator), denominator: String(scale.denominator) },
      accountSetupUsdcAtoms: usdcEquivalent(order.costs.setup.lamports, rate),
      additionalNetworkFundingUsdcAtoms: funding ? { numerator: funding.inputAtoms, denominator: "1" } :
        usdcEquivalent("0", null),
      additionalNetworkCostUsdcAtoms: usdcEquivalent(String(userNative - userSetup), rate),
      userNativeCostUsdcAtoms: usdcEquivalent(String(userNative), rate),
      residualNetworkReserveUsdcAtoms: residual === null ? null : usdcEquivalent(residual, rate),
      valuationSource: funding ? "simulated-funding-order" : rateReference ? "sol-usdc-indicative-quote" : null,
      tradingFee: order.costs.tradingFee, sponsorship: order.costs.sponsorship, fundingConversionRequired: funding !== null };
  }

  const original = await investment(budget, "investment");
  if (!fresh()) return unavailable("stale-evidence");
  if (direction === "buy" && original?.costs.sponsorship !== "fully-sponsored" && alternativeInputAtoms !== undefined) {
    const amount = u64(alternativeInputAtoms);
    if (amount > zero && amount !== budget && amount <= u64(balance.usdc.availableAtoms) && amount <= u64(policy.maximumBuyAtoms)) {
      const result = await inspect(input, output, amount, "alternative", "jupiterz");
      if (result?.verification === "simulated" && result.costs.sponsorship === "fully-sponsored") alternative = result;
    }
  }
  if (!original) return unavailable(rateLimited ? "rate-limited" : "no-supported-route");
  if (!freshCandidate(original)) return unavailable("stale-evidence");
  if (original.verification === "simulated") {
    const reference = original.costs.sponsorship === "fully-sponsored" ? null : await valuation(original.costs.netNativeConsumptionLamports);
    if (!freshCandidate(original)) return unavailable("stale-evidence");
    return { ...shared(), kind: original.costs.sponsorship === "fully-sponsored" ? "direct-sponsored" : "direct-user-funded",
      investment: { ...original, verification: "simulated" },
      terms: terms(original, null, original.costs.residualLamports, reference?.rate),
      expiresAt: Math.min(original.expiresAt, reference?.expiresAt ?? Infinity) };
  }
  if (direction === "sell") return unavailable("sell-requires-existing-funds");
  if (rateLimited) return unavailable("rate-limited");

  const cap = budget > maxFundingAtoms ? maxFundingAtoms : budget - BigInt(1);
  if (!cap) return unavailable("funding-unavailable");
  const shortfall = u64(original.costs.additionalLamports);
  const target = shortfall + fundingMargin(shortfall);
  let fundingAtoms: bigint;
  try {
    // A taker-free quote provides a sizing ratio only. The candidate with a
    // taker and exact sized input must pass independent simulation and minimum output checks.
    const response = await get({ inputMint: usdc.mint, outputMint: native.mint, inputAtoms: String(cap) }, false);
    if (!response || response.raw.transaction !== null || response.raw.taker != null || response.raw.swapMode !== "ExactIn" ||
      response.raw.errorCode != null || response.raw.error != null || response.raw.errorMessage != null ||
      now() < response.observedAt || now() >= response.observedAt + policy.freshnessMs) return unavailable("funding-unavailable");
    const quote = normalizeJupiterAmounts(response.raw);
    const minimum = u64(quote.minimumOutputAtoms);
    if (quote.inputAtoms !== String(cap) || quote.inputMint !== usdc.mint || quote.outputMint !== native.mint || !minimum) {
      return unavailable("funding-unavailable");
    }
    fundingAtoms = (target * cap + minimum - BigInt(1)) / minimum;
  } catch (error) {
    attempts.push({ router: null, stage: "funding", result: "rejected", diagnostic: canaryReviewFailure(error, "unexpected_review_failure") });
    return unavailable(rateLimited ? "rate-limited" : "funding-unavailable");
  }
  if (fundingAtoms > cap) return unavailable("insufficient-funding-output");
  const funding = await inspect(usdc, native, fundingAtoms, "funding", "jupiterz");
  if (!funding || funding.verification !== "simulated" || !funding.nativeOutput ||
    funding.costs.sponsorship !== "fully-sponsored") return unavailable(rateLimited ? "rate-limited" : "funding-unavailable");
  const credited = u64(funding.minimumOutputAtoms);
  if (credited < target || nativeBalance + credited < minimumResidual) return unavailable("insufficient-funding-output");

  const reduced = await investment(budget - fundingAtoms, "requote");
  if (!freshCandidate(funding) || reduced && !freshCandidate(reduced)) return unavailable("stale-evidence");
  if (!reduced) return unavailable(rateLimited ? "rate-limited" : "investment-requote-unavailable");
  if (reduced.verification === "simulated") {
    // The new order needs no conversion. Present it as a fresh alternative.
    if (reduced.costs.sponsorship === "fully-sponsored" && direction === "buy") {
      return { ...shared(), kind: "direct-sponsored", investment: { ...reduced, verification: "simulated" }, terms: terms(reduced, null, reduced.costs.residualLamports),
        expiresAt: reduced.expiresAt };
    }
    return unavailable("investment-requote-unavailable");
  }
  const revisedShortfall = u64(reduced.costs.additionalLamports);
  const revisedMargin = fundingMargin(revisedShortfall);
  if (credited < revisedShortfall + revisedMargin) return unavailable("insufficient-funding-output");
  const residual = String(nativeBalance + credited - u64(reduced.costs.netNativeConsumptionLamports));
  return { ...shared(), kind: "funding-required", investment: { ...reduced, verification: "conditional" },
    funding: { ...funding, verification: "simulated" }, marginLamports: String(revisedMargin), projectedResidualLamports: residual,
    terms: terms(reduced, funding, residual),
    expiresAt: Math.min(reduced.expiresAt, funding.expiresAt) };
}
