import { address, type createSolanaRpc, type Slot, type TransactionMessageBytesBase64 } from "@solana/kit";
import { walletNetworks } from "../portfolio/networks.mts";
import { mintQuantityRatio } from "../xstocks/mint-amounts.mts";
import { integer, u64 } from "./amounts.mts";
import { type CanaryReviewDiagnostic, CanaryReviewFailure, canaryReviewFailure } from "./canary-review-diagnostics.mts";
import { investmentCosts, usdcEquivalent, type ExactUsdc, type InvestmentCosts, type NativeCost } from "./investment-costs.mts";
import { isJupiterRouter, jupiterExpiry, jupiterNetworkCosts, jupiterRequestId, jupiterRouteSummary, validatePlanningQuote, type JupiterQuoteRequest, type JupiterRouter } from "./jupiter-contract.mts";
import { SOL_FEE_MINT } from "./jupiter-economics.mts";
import { inspectJupiterDiagnosticOrder, takerTokenAddress, type TradeMint } from "./jupiter-order-inspection.mts";
import type { createJupiterDiagnosticOrderGet } from "./jupiter-quote-transport.mts";
import type { RecoveryTarget } from "./jupiter-recovery.mts";
import type { SimulationRpc } from "./jupiter-simulation.mts";
import { decodeV0Transaction } from "./wire.mts";
import type { MintAmountEvidence } from "../xstocks/mint-amounts.mts";

const network = walletNetworks.mainnet;
const usdc = { mint: network.usdcMint, tokenProgram: network.usdcProgram, decimals: network.usdcDecimals };
const native = { mint: SOL_FEE_MINT, tokenProgram: network.usdcProgram, decimals: 9 };
export type InvestmentPlanningPolicy = {
  maximumBuyAtoms: string;
  maximumSellOutputAtoms: string;
  maximumSlippageBps: number;
  requoteSlippageBps: number;
  maximumPriceImpactBps: number;
  maximumTradingRateBps: number;
  maximumNetworkLamports: number;
  maximumRentLamports: number;
  fundingCapAtoms: string;
  fundingMarginCapLamports: string;
  freshnessMs: number;
};
type PlanningBalance = {
  wallet: string; slot: string; observedAt: number; expiresAt: number;
  usdc: { atoms: string; availableAtoms: string };
  xstock: { atoms: string; availableAtoms: string; mint: MintAmountEvidence };
};
const maximumOrderRequests = 12;
const zero = BigInt(0);
const noCost: NativeCost = Object.freeze({ payer: null, lamports: "0" });
const disabled = { eligibleForExecution: false } as const;

type Rpc = Parameters<typeof inspectJupiterDiagnosticOrder>[0]["rpc"] & SimulationRpc & Pick<ReturnType<typeof createSolanaRpc>, "getFeeForMessage">;
type Router = JupiterRouter | "unknown";
type Requote = { slippageBps?: number; excludeRouter?: JupiterRouter };
type RouteAttempt = { router: Router | null; stage: "investment" | "funding" | "requote" | "alternative" | "valuation";
  result: "verified" | "conditional" | "quote" | "rejected";
  requestedSlippageBps: number | null;
  returnedSlippageBps: number | null;
  route: ReturnType<typeof jupiterRouteSummary>;
  diagnostic?: CanaryReviewDiagnostic };
type Candidate = {
  profile: "managed-swap-v0" | "jupiterz-investment-v0" | "jupiterz-native-funding-v0";
  router: Router;
  route: ReturnType<typeof jupiterRouteSummary>;
  requestedSlippageBps: number | null;
  returnedSlippageBps: number;
  simulatedOutputAtoms: string | null;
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
export type VerifiedInvestmentOrder = {
  candidate: Candidate;
  raw: Record<string, unknown>;
  settlement: Pick<RecoveryTarget, "managed" | "lookupTables" | "transfer"> & {
    balanceEffectCommitment: string; cpiCommitment: string; feeLamports: string;
  };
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

function prefer(a: Candidate, b: Candidate) {
  if (a.verification !== b.verification) return a.verification === "simulated" ? a : b;
  // Output already reflects embedded trading fees. Compare at the same input.
  for (const [left, right] of [
    [u64(a.minimumOutputAtoms), u64(b.minimumOutputAtoms)],
    [u64(a.expectedOutputAtoms), u64(b.expectedOutputAtoms)],
    [u64(b.costs.netNativeConsumptionLamports), u64(a.costs.netNativeConsumptionLamports)],
    [u64(b.costs.nativeRequiredLamports), u64(a.costs.nativeRequiredLamports)],
    [BigInt(a.expiresAt), BigInt(b.expiresAt)],
  ]) {
    if (left !== right) return left > right ? a : b;
  }
  return a;
}

export async function planInvestment({ balance, direction, inputAtoms, alternativeInputAtoms, asset, rpc, orderGet, now, policy, selected, directOnly = false, searchSponsored = false }: {
  balance: PlanningBalance; direction: "buy" | "sell"; inputAtoms: string; alternativeInputAtoms?: string;
  asset: TradeMint; rpc: Rpc; orderGet: ReturnType<typeof createJupiterDiagnosticOrderGet>;
  now: () => number; policy: InvestmentPlanningPolicy;
  searchSponsored?: boolean; selected?: (order: VerifiedInvestmentOrder, fundingValuation?: ExactUsdc) => void; directOnly?: boolean;
}): Promise<InvestmentPlan> {
  if (typeof window !== "undefined") throw new Error("investment-server-only");
  const attempts: RouteAttempt[] = [];
  const maxMarginLamports = u64(policy.fundingMarginCapLamports);
  const maxFundingAtoms = u64(policy.fundingCapAtoms);
  function fundingMargin(shortfall: bigint) {
    const margin = (shortfall + BigInt(49)) / BigInt(50);
    return margin < maxMarginLamports ? margin : maxMarginLamports;
  }
  let alternative: Candidate | null = null;
  const orders = new WeakMap<Candidate, VerifiedInvestmentOrder>();
  function select(candidate: Candidate, fundingValuation?: ExactUsdc) {
    if (!selected) return;
    const verified = orders.get(candidate);
    if (!verified) throw new Error("incomplete-execution-evidence");
    selected(verified, fundingValuation);
  }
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
  let requests = 0;
  function freshCandidate(candidate: Candidate) {
    return fresh() && now() >= candidate.observedAt && now() < candidate.expiresAt;
  }

  async function get(request: JupiterQuoteRequest, withTaker: boolean, options?: Requote | "jupiterz") {
    if (rateLimited || requests >= maximumOrderRequests || !fresh()) return null;
    requests++;
    const observedAt = now();
    const response = await orderGet(request, withTaker, options).catch(() => ({ kind: "provider-failure" } as const));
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

  function attempt(stage: RouteAttempt["stage"], options?: Requote | "jupiterz"): RouteAttempt {
    return { stage, router: null, result: "rejected", requestedSlippageBps: typeof options === "object" ? options.slippageBps ?? null : null,
      returnedSlippageBps: null, route: [] };
  }

  function recordRoute(row: RouteAttempt, raw: Record<string, unknown>) {
    row.router = isJupiterRouter(raw.router) ? raw.router : "unknown";
    row.route = jupiterRouteSummary(raw.routePlan);
    if (typeof raw.slippageBps === "number" && Number.isInteger(raw.slippageBps) && raw.slippageBps >= 0 && raw.slippageBps <= 10_000) {
      row.returnedSlippageBps = raw.slippageBps;
    }
  }

  function validateQuote(raw: Record<string, unknown>, request: JupiterQuoteRequest, taker: string | null, requested?: number) {
    try {
      return validatePlanningQuote(raw, request, taker, policy, requested);
    } catch (error) {
      const reason = error instanceof Error ? error.message : "";
      if (reason === "policy_slippage" || reason === "policy_price_impact" || reason === "policy_price_impact_invalid" ||
          reason === "policy_minimum_output") throw new CanaryReviewFailure(reason);
      throw new CanaryReviewFailure("inspection_failed", { phase: "order-metadata", reason });
    }
  }

  async function inspect(inMint: TradeMint, outMint: TradeMint, atoms: bigint, stage: RouteAttempt["stage"], options?: Requote | "jupiterz") {
    const request = { inputMint: inMint.mint, outputMint: outMint.mint, inputAtoms: String(atoms) };
    const observation = attempt(stage, options);
    try {
      const response = await get(request, true, options);
      if (!response) return null;
      const { raw, observedAt } = response;
      recordRoute(observation, raw);
      if (raw.errorCode != null || raw.error != null || raw.errorMessage != null) {
        throw new CanaryReviewFailure("jupiter_order_unavailable", { metadata: { providerErrorCode: typeof raw.errorCode === "number" ? raw.errorCode : undefined } });
      }
      if (typeof raw.transaction !== "string" || !raw.transaction) throw new CanaryReviewFailure("jupiter_missing_transaction");
      try {
        jupiterRequestId(raw.requestId);
      } catch {
        throw new CanaryReviewFailure("jupiter_invalid_request_id");
      }
      const amounts = validateQuote(raw, request, balance.wallet, observation.requestedSlippageBps ?? undefined);
      const feeBps = integer(raw.feeBps, 0, 10_000);
      if (feeBps > policy.maximumTradingRateBps) throw new CanaryReviewFailure("policy_trading_fee");
      if (direction === "sell" && u64(amounts.outputAtoms) > u64(policy.maximumSellOutputAtoms)) throw new CanaryReviewFailure("policy_sell_volume");

      const inspected = await inspectJupiterDiagnosticOrder({ rpc, simulationRpc: rpc, managedRpc: rpc, raw, request,
        taker: balance.wallet, input: inMint, output: outMint, observedAt, now, planning: true });
      if ("phase" in inspected) throw new CanaryReviewFailure("inspection_failed", { phase: inspected.phase, reason: inspected.reason });
      const managed = "managedSimulation" in inspected ? inspected.managedSimulation : undefined;
      if (!("providerExpiresAt" in inspected) || (!managed && !inspected.providerExpiresAt) ||
          u64(inspected.blockhashSlot) < balanceSlot) throw new CanaryReviewFailure("simulation_evidence");
      const sim = managed ?? inspected.simulation;
      if (!sim) throw new CanaryReviewFailure("simulation_evidence");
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
      const startsWith = sim.status === "requires-funding" ? sim.available : sim.effects.takerSolLamportsBefore;
      const startsWithInput = sim.status === "requires-funding" ? sim.inputAtomsBefore : sim.effects.inputAtomsBefore;
      if (u64(startsWith) !== nativeBalance || startsWithInput !== (inMint.mint === usdc.mint ? balance.usdc : balance.xstock).atoms ||
          ("residual" in sim && u64(sim.residual) !== minimumResidual)) throw new CanaryReviewFailure("balance_accounts");
      const mint = balance.xstock.mint;
      if (stage !== "funding" && !inspected.mints.some(row => row.mint === mint.mint && row.multiplier === mint.multiplier)) {
        throw new CanaryReviewFailure("mint_scale_changed");
      }
      const metadata = jupiterNetworkCosts(raw);
      const fee = BigInt(metadata.signature.lamports!) + BigInt(metadata.priority.lamports!);
      if (fee > BigInt(policy.maximumNetworkLamports)) throw new CanaryReviewFailure("policy_network_fee");
      if ("available" in sim && !managed) {
        const message = Buffer.from(decodeV0Transaction(raw.transaction).messageBytes).toString("base64") as TransactionMessageBytesBase64;
        const networkFee = await rpc.getFeeForMessage(message, { commitment: "confirmed", minContextSlot: u64(sim.slot) as Slot })
          .send({ abortSignal: AbortSignal.timeout(5_000) });
        if (u64(String(networkFee.context.slot)) < u64(sim.slot) || networkFee.value !== fee) {
          throw new CanaryReviewFailure("simulation_evidence", { reason: "unexpected-network-fee" });
        }
      }
      const rent = sim.status === "requires-funding" ? sim.rent : sim.effects.ata.rentLamports;
      if (u64(rent) > BigInt(policy.maximumRentLamports)) throw new CanaryReviewFailure("policy_rent");
      const setupAddress = managed && "setupPayer" in managed ? managed.setupPayer : metadata.rent.payer;
      const networkPayer = inspected.sponsorship === "market-maker" ? "market-maker" : inspected.sponsorship === "taker" ? "taker" : "jupiter";
      const setupPayer = rent === "0" ? null : setupAddress === balance.wallet ? "taker" :
        setupAddress === inspected.feePayer ? networkPayer : "jupiter";
      const temporaryFunding = verified?.temporaryFunding;
      const temporaryRefund = verified?.temporaryRefund;
      if (verified && (temporaryFunding === undefined || temporaryRefund === undefined)) throw new CanaryReviewFailure("simulation_evidence");
      const platform = raw.platformFee && typeof raw.platformFee === "object" ? raw.platformFee : null;
      const costs = investmentCosts({
        signature: { payer: networkPayer, lamports: String(metadata.signature.lamports!) },
        priority: { payer: networkPayer, lamports: String(metadata.priority.lamports!) },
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
      const expiresAt = Math.min(balance.expiresAt, inspected.providerExpiresAt ?? Infinity, inspected.mintEvidenceValidUntil,
        observedAt + policy.freshnessMs);
      const candidate: Candidate = { ...disabled,
        profile: managed ? "managed-swap-v0" : stage === "funding" ? "jupiterz-native-funding-v0" : "jupiterz-investment-v0",
        router: amounts.router, route: observation.route, requestedSlippageBps: observation.requestedSlippageBps,
        returnedSlippageBps: amounts.slippageBps, simulatedOutputAtoms: verified?.outputCreditAtoms ?? null,
        verification: verified ? "simulated" : "conditional",
        inputMint: request.inputMint, outputMint: request.outputMint, inputAtoms: request.inputAtoms,
        expectedOutputAtoms: amounts.outputAtoms, minimumOutputAtoms: amounts.minimumOutputAtoms,
        costs, nativeOutput: verified?.nativeOutput === true, observedAt, expiresAt, rpcSlot: sim.slot,
        messageCommitment: inspected.messageCommitment, balanceEffectCommitment: verified?.balanceEffectCommitment ?? null,
        blockhashSlot: inspected.blockhashSlot, providerLastValidBlockHeight: inspected.providerLastValidBlockHeight };
      if (!freshCandidate(candidate)) throw new CanaryReviewFailure("order_expired");
      if (verified?.balanceEffectCommitment && selected) {
        orders.set(candidate, { candidate, raw, settlement: {
          balanceEffectCommitment: verified.balanceEffectCommitment, cpiCommitment: verified.cpiCommitment,
          feeLamports: verified.feeLamports,
          ...("managed" in verified && "lookupTables" in inspected
            ? { managed: verified.managed, lookupTables: inspected.lookupTables }
            : { transfer: { inputAccount: await takerTokenAddress(balance.wallet, inMint),
              outputAccount: await takerTokenAddress(balance.wallet, outMint), nativeOutput: candidate.nativeOutput,
              accountSetupLamports: rent, userSetupLamports: setupPayer === "taker" ? rent : "0" } }),
        } });
      }
      observation.result = verified ? "verified" : "conditional";
      return candidate;
    } catch (error) {
      observation.diagnostic = canaryReviewFailure(error, "unexpected_review_failure");
      return null;
    } finally {
      if (observation.diagnostic || observation.router !== null) attempts.push(observation);
    }
  }

  async function candidates(inMint: TradeMint, outMint: TradeMint, atoms: bigint, stage: RouteAttempt["stage"]) {
    const acceptable = (candidate: Candidate | null): candidate is Candidate => candidate !== null &&
      (stage !== "funding" || candidate.verification === "simulated" && candidate.nativeOutput &&
        candidate.costs.sponsorship === "fully-sponsored") && freshCandidate(candidate);
    const first = await inspect(inMint, outMint, atoms, stage);
    if (acceptable(first) && first.verification === "simulated") return compareSponsorship(first, inMint, outMint, atoms, stage);
    const initial = attempts.at(-1);
    // Explicit slippage is useful when RTSE is out of bounds. Other failures
    // get a distinct routing request without repeating the rejected order.
    const slippage = initial?.returnedSlippageBps;
    const needsRequote = slippage != null && slippage > policy.maximumSlippageBps ||
      !isJupiterRouter(initial?.router) && initial?.diagnostic?.code === "jupiter_http_rejection";
    const retry = needsRequote ? await inspect(inMint, outMint, atoms, stage, { slippageBps: policy.requoteSlippageBps }) : null;
    if (acceptable(retry) && retry.verification === "simulated") return compareSponsorship(retry, inMint, outMint, atoms, stage);
    const rejectedRouter = attempts.at(-1)?.router;
    const fallback = stage === "funding" && rejectedRouter !== "jupiterz" ? "jupiterz" :
      isJupiterRouter(rejectedRouter) ? { excludeRouter: rejectedRouter } : null;
    const other = fallback && !rateLimited ? await inspect(inMint, outMint, atoms, stage, fallback) : null;
    return [first, retry, other].filter(acceptable).reduce<Candidate | null>((best, next) => best ? prefer(best, next) : next, null);
  }

  async function indicative(request: JupiterQuoteRequest, stage: "valuation" | "funding") {
    let options: Requote | undefined;
    for (let i = 0; i < 2; i++) {
      const observation = attempt(stage, options);
      try {
        const response = await get(request, false, options);
        if (!response) return null;
        const { raw, observedAt } = response;
        recordRoute(observation, raw);
        const quote = validateQuote(raw, request, null, options?.slippageBps);
        const expiresAt = Math.min(balance.expiresAt, observedAt + policy.freshnessMs,
          raw.expireAt == null ? Infinity : jupiterExpiry(raw.expireAt, quote.router));
        if (now() < observedAt || now() >= expiresAt) throw new CanaryReviewFailure("order_expired");
        observation.result = "quote";
        attempts.push(observation);
        return { rate: { numerator: quote.minimumOutputAtoms, denominator: quote.inputAtoms }, expiresAt };
      } catch (error) {
        observation.diagnostic = canaryReviewFailure(error, "valuation_reference_unavailable");
        attempts.push(observation);
        if (rateLimited || !isJupiterRouter(observation.router)) return null;
        options = observation.diagnostic.code === "policy_slippage" ? { slippageBps: policy.requoteSlippageBps } :
          { excludeRouter: observation.router };
      }
    }
    return null;
  }

  const nativeRates = new Map<string, Awaited<ReturnType<typeof indicative>>>();
  async function nativeRate(order: Candidate) {
    const cost = order.costs.netNativeConsumptionLamports;
    if (cost === "0") return null;
    if (!nativeRates.has(cost)) nativeRates.set(cost, await indicative({ inputMint: native.mint, outputMint: usdc.mint,
      inputAtoms: cost }, "valuation"));
    const result = nativeRates.get(cost);
    return result && now() < result.expiresAt ? result : null;
  }

  async function compareSponsorship(first: Candidate, inMint: TradeMint, outMint: TradeMint, atoms: bigint, stage: RouteAttempt["stage"]) {
    if (stage === "funding" || first.costs.sponsorship === "fully-sponsored" ||
        first.costs.netNativeConsumptionLamports === "0" || rateLimited) return first;
    const other = await inspect(inMint, outMint, atoms, stage,
      isJupiterRouter(first.router) ? { excludeRouter: first.router } : "jupiterz");
    if (!other || other.verification !== "simulated" || other.costs.sponsorship !== "fully-sponsored") return first;
    if (!freshCandidate(first)) return other;
    const pairs = [[u64(first.minimumOutputAtoms), u64(other.minimumOutputAtoms)],
      [u64(first.expectedOutputAtoms), u64(other.expectedOutputAtoms)]];
    if (pairs.every(([a, b]) => b >= a)) return other;
    // The protected and expected output can each fall by at most 1%, and
    // only when the independently valued saving covers both differences.
    if (pairs.some(([a, b]) => b * BigInt(100) < a * BigInt(99))) return first;
    const reference = await nativeRate(first);
    if (!freshCandidate(other)) return first;
    if (!freshCandidate(first)) return other;
    if (!reference) return first;
    const value = direction === "buy" ? atoms : u64(first.expectedOutputAtoms);
    const base = direction === "buy" ? u64(first.expectedOutputAtoms) : value;
    return pairs.every(([a, b]) => (a - b) * value * u64(reference.rate.denominator) <=
      base * u64(first.costs.netNativeConsumptionLamports) * u64(reference.rate.numerator)) ? other : first;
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

  const original = await candidates(input, output, budget, "investment");
  if (!fresh()) return unavailable("stale-evidence");
  if (direction === "buy" && original?.costs.sponsorship !== "fully-sponsored" &&
      (alternativeInputAtoms !== undefined || searchSponsored && original)) {
    const amount = alternativeInputAtoms !== undefined ? u64(alternativeInputAtoms) :
      [budget * BigInt(2), u64(balance.usdc.availableAtoms), u64(policy.maximumBuyAtoms)]
        .reduce((lowest, value) => value < lowest ? value : lowest);
    if ((alternativeInputAtoms === undefined ? amount > budget : amount > zero && amount !== budget) &&
        amount <= u64(balance.usdc.availableAtoms) && amount <= u64(policy.maximumBuyAtoms)) {
      const result = await inspect(input, output, amount, "alternative");
      if (result?.verification === "simulated" && result.costs.sponsorship === "fully-sponsored") alternative = result;
    }
  }
  if (!original) return unavailable(rateLimited ? "rate-limited" : "no-supported-route");
  if (!freshCandidate(original)) return unavailable("stale-evidence");
  if (original.verification === "simulated") {
    const reference = await nativeRate(original);
    if (!freshCandidate(original)) return unavailable("stale-evidence");
    select(original);
    return { ...shared(), kind: original.costs.sponsorship === "fully-sponsored" ? "direct-sponsored" : "direct-user-funded",
      investment: { ...original, verification: "simulated" },
      terms: terms(original, null, original.costs.residualLamports, reference?.rate),
      expiresAt: Math.min(original.expiresAt, reference?.expiresAt ?? Infinity) };
  }
  if (direction === "sell") return unavailable("sell-requires-existing-funds");
  if (rateLimited) return unavailable("rate-limited");
  if (directOnly) return unavailable("investment-requote-unavailable");

  const cap = budget > maxFundingAtoms ? maxFundingAtoms : budget - BigInt(1);
  if (!cap) return unavailable("funding-unavailable");
  const shortfall = u64(original.costs.additionalLamports);
  const target = shortfall + fundingMargin(shortfall);
  const sizing = await indicative({ inputMint: usdc.mint, outputMint: native.mint, inputAtoms: String(cap) }, "funding");
  if (!sizing) return unavailable(rateLimited ? "rate-limited" : "funding-unavailable");
  const minimum = u64(sizing.rate.numerator);
  const fundingAtoms = (target * cap + minimum - BigInt(1)) / minimum;
  if (fundingAtoms > cap) return unavailable("insufficient-funding-output");
  const funding = await candidates(usdc, native, fundingAtoms, "funding");
  if (!funding || funding.verification !== "simulated" || !funding.nativeOutput ||
    funding.costs.sponsorship !== "fully-sponsored") return unavailable(rateLimited ? "rate-limited" : "funding-unavailable");
  const credited = u64(funding.minimumOutputAtoms);
  if (credited < target || nativeBalance + credited < minimumResidual) return unavailable("insufficient-funding-output");

  const reduced = await candidates(input, output, budget - fundingAtoms, "requote");
  if (!freshCandidate(funding) || reduced && !freshCandidate(reduced)) return unavailable("stale-evidence");
  if (!reduced) return unavailable(rateLimited ? "rate-limited" : "investment-requote-unavailable");
  if (reduced.verification === "simulated") {
    // The new order needs no conversion. Present it as a fresh alternative.
    const reference = await nativeRate(reduced);
    if (!freshCandidate(reduced)) return unavailable("stale-evidence");
    select(reduced);
    return { ...shared(), kind: reduced.costs.sponsorship === "fully-sponsored" ? "direct-sponsored" : "direct-user-funded", investment: { ...reduced, verification: "simulated" }, terms: terms(reduced, null, reduced.costs.residualLamports, reference?.rate),
      expiresAt: Math.min(reduced.expiresAt, reference?.expiresAt ?? Infinity) };
  }
  const revisedShortfall = u64(reduced.costs.additionalLamports);
  const revisedMargin = fundingMargin(revisedShortfall);
  if (credited < revisedShortfall + revisedMargin) return unavailable("insufficient-funding-output");
  const residual = String(nativeBalance + credited - u64(reduced.costs.netNativeConsumptionLamports));
  const reference = selected ? await indicative({ inputMint: native.mint, outputMint: usdc.mint,
    inputAtoms: funding.minimumOutputAtoms }, "valuation") : null;
  if (!freshCandidate(funding) || !freshCandidate(reduced)) return unavailable("stale-evidence");
  select(funding, reference?.rate);
  return { ...shared(), kind: "funding-required", investment: { ...reduced, verification: "conditional" },
    funding: { ...funding, verification: "simulated" }, marginLamports: String(revisedMargin), projectedResidualLamports: residual,
    terms: terms(reduced, funding, residual),
    expiresAt: Math.min(reduced.expiresAt, funding.expiresAt, reference?.expiresAt ?? Infinity) };
}
