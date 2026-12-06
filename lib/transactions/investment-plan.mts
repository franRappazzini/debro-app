import { address, type createSolanaRpc, type Slot, type TransactionMessageBytesBase64 } from "@solana/kit";
import { walletNetworks } from "../portfolio/networks.mts";
import { mintQuantityRatio } from "../xstocks/mint-amounts.mts";
import { integer, u64 } from "./amounts.mts";
import { type CanaryReviewDiagnostic, CanaryReviewFailure, canaryReviewFailure, exactDiagnosticAmount, lastMeaningfulDiagnostic } from "./canary-review-diagnostics.mts";
import { investmentCosts, usdcEquivalent, type ExactUsdc, type InvestmentCosts, type NativeCost } from "./investment-costs.mts";
import { d4aManagedSaleAuthorization } from "./investment-execution-policy.mts";
import { isJupiterRouter, jupiterExpiry, jupiterNetworkCosts, jupiterNoRoute, jupiterRequestId, jupiterRouteSummary, slippageFloor, validatePlanningQuote, type JupiterQuoteRequest, type JupiterRouter } from "./jupiter-contract.mts";
import { SOL_FEE_MINT } from "./jupiter-economics.mts";
import { inspectJupiterDiagnosticOrder, takerTokenAddress, type TradeMint } from "./jupiter-order-inspection.mts";
import type { createJupiterDiagnosticOrderGet, JupiterGetBudget, OrderOptions } from "./jupiter-quote-transport.mts";
import { slippageCeilingBps, slippageRequestBps, type SlippageSetting } from "./slippage-settings.mts";
import type { RecoveryTarget } from "./jupiter-recovery.mts";
import type { SimulationRpc } from "./jupiter-simulation.mts";
import { decodeV0Transaction } from "./wire.mts";
import type { MintAmountEvidence } from "../xstocks/mint-amounts.mts";

const network = walletNetworks.mainnet;
const usdc = { mint: network.usdcMint, tokenProgram: network.usdcProgram, decimals: network.usdcDecimals };
const native = { mint: SOL_FEE_MINT, tokenProgram: network.usdcProgram, decimals: 9 };
export type InvestmentPlanningPolicy = {
  maximumBuyAtoms: string;
  exactBuyAtoms?: string;
  maximumSellOutputAtoms: string;
  requireFixedSaleOutput?: boolean;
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
type Requote = OrderOptions;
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
  priceImpactBps: number;
  priceImpactFavorable: boolean;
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
export type NativeValuations = Map<string, { rate: ExactUsdc; expiresAt: number; cacheUntil: number }>;
type Alternative = { inputAtoms: string; expectedOutputAtoms: string; minimumOutputAtoms: string; expiresAt: number };
type UnavailableReason = "invalid-budget" | "insufficient-balance" | "stale-evidence" | "native-balance-unverified" |
  "provider-temporary" | "rate-limited" | "no-supported-route" | "sell-requires-existing-funds" | "funding-unavailable" |
  "insufficient-funding-output" | "investment-requote-unavailable";
export type InvestmentFailureKind = "no-provider-route" | "unsupported-format" | "simulation-failure" |
  "insufficient-network-funds" | "slippage-restriction" | "canary-restriction" | "rate-limit" | "timeout" |
  "provider-failure" | "insufficient-balance" | "stale-evidence" | "unclassified";

/** Keep the legacy reason for clients while exposing a precise Preview failure class. */
export function investmentFailureKind(code: string | undefined, reason?: UnavailableReason,
  diagnostic?: CanaryReviewDiagnostic): InvestmentFailureKind {
  switch (code) {
    case "jupiter_no_route": case "jupiter_route_build_unavailable": return "no-provider-route";
    case "jupiter_malformed_response": case "jupiter_order_unavailable": case "jupiter_missing_transaction":
    case "jupiter_router_mismatch": case "jupiter_wallet_requirement": case "provider_expiry_missing":
    case "mint_scale_changed": return "unsupported-format";
    case "simulation_profile": case "simulation_evidence": case "inspection_failed": case "balance_accounts": return "simulation-failure";
    case "simulation_rpc_error": return diagnostic?.metadata?.insufficientLamports === 1 ? "insufficient-network-funds" : "simulation-failure";
    case "policy_slippage": return "slippage-restriction";
    case "policy_buy_amount": case "policy_sell_volume": case "policy_price_impact": case "policy_price_impact_invalid":
    case "policy_trading_fee": case "policy_network_fee": case "policy_rent": case "policy_minimum_output":
    case "policy_sale_output_unverified": case "policy_sale_output_quoted": case "policy_authorization":
    case "policy_managed_sale_authorization": case "policy_campaign_operations": case "policy_campaign_native_cost":
    case "policy_quoted_volume": case "policy_reservation": case "policy_campaign_unresolved": return "canary-restriction";
    case "jupiter_rate_limited": case "review_rate_limited": return "rate-limit";
    case "jupiter_timeout": return "timeout";
    case "jupiter_provider_failure": case "jupiter_missing_credentials": case "jupiter_http_rejection": return "provider-failure";
    case "insufficient_balance": return "insufficient-balance";
    default: break;
  }
  if (reason === "rate-limited") return "rate-limit";
  if (reason === "insufficient-balance") return "insufficient-balance";
  if (reason === "stale-evidence") return "stale-evidence";
  if (reason === "funding-unavailable" || reason === "insufficient-funding-output") return "insufficient-network-funds";
  return "unclassified";
}

export type InvestmentPlan = typeof disabled & { totalUsdcBudgetAtoms: string; direction: "buy" | "sell"; attempts: RouteAttempt[]; orderRequests: number; optionalAlternative: Alternative | null } & (
  | { kind: "direct-sponsored" | "direct-user-funded"; investment: Candidate & { verification: "simulated" }; terms: Presentation; expiresAt: number }
  | { kind: "funding-required"; investment: Candidate & { verification: "conditional" };
      funding: Candidate & { verification: "simulated" }; marginLamports: string; projectedResidualLamports: string; terms: Presentation; expiresAt: number }
  | { kind: "unavailable"; reason: UnavailableReason; failure: InvestmentFailureKind; retryAt?: number }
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

export async function planInvestment({ balance, direction, inputAtoms, alternativeInputAtoms, asset, rpc, orderGet, now, policy, selected, directOnly = false, searchSponsored = false, requestSignal, ticket = false, nativeValuations, slippage, canaryLimits = true, managedSale = false }: {
  balance: PlanningBalance; direction: "buy" | "sell"; inputAtoms: string; alternativeInputAtoms?: string;
  asset: TradeMint; rpc: Rpc; orderGet: ReturnType<typeof createJupiterDiagnosticOrderGet>;
  now: () => number; policy: InvestmentPlanningPolicy; slippage?: SlippageSetting;
  requestSignal?: AbortSignal; ticket?: boolean; nativeValuations?: NativeValuations;
  searchSponsored?: boolean; selected?: (order: VerifiedInvestmentOrder, fundingValuation?: ExactUsdc) => void; directOnly?: boolean;
  /** Temporary canary limits gate executable authority. General planning still verifies shape, economics and solvency. */
  canaryLimits?: boolean;
  /** The D4-A managed-sale consent permits an independently verified ExactIn sale within its quoted-output cap. */
  managedSale?: boolean;
}): Promise<InvestmentPlan> {
  if (typeof window !== "undefined") throw new Error("investment-server-only");
  const attempts: RouteAttempt[] = [];
  const requestLimit = ticket ? 6 : maximumOrderRequests;
  const deadline = Math.min(balance.expiresAt, now() + 14_000);
  const signal = AbortSignal.any([AbortSignal.timeout(14_000), ...(requestSignal ? [requestSignal] : [])]);
  const orderBudget: JupiterGetBudget = { remaining: requestLimit, deadline, signal };
  let retryAt: number | undefined;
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
  const shared = () => ({ ...disabled, orderRequests: requestLimit - orderBudget.remaining, direction, totalUsdcBudgetAtoms: direction === "buy" ? inputAtoms : "0", attempts,
    optionalAlternative: alternative && freshCandidate(alternative) ? { inputAtoms: alternative.inputAtoms,
      expectedOutputAtoms: alternative.expectedOutputAtoms, minimumOutputAtoms: alternative.minimumOutputAtoms,
      expiresAt: alternative.expiresAt } : null });
  const unavailable = (reason: UnavailableReason) => {
    const diagnostic = [...attempts].reverse().find(attempt => attempt.diagnostic &&
      ["canary-restriction", "slippage-restriction"].includes(investmentFailureKind(attempt.diagnostic.code)))?.diagnostic
      ?? lastMeaningfulDiagnostic(attempts);
    return ({ ...shared(), kind: "unavailable", reason,
      failure: investmentFailureKind(diagnostic?.code, reason, diagnostic),
      ...(retryAt === undefined || !["rate-limited", "provider-temporary", "no-supported-route", "funding-unavailable",
        "investment-requote-unavailable", "stale-evidence"].includes(reason) ? {} : { retryAt }) } as const);
  };
  const fresh = () => now() >= balance.observedAt && now() < balance.expiresAt;
  if (!fresh()) return unavailable("stale-evidence");
  const budget = u64(inputAtoms);
  if (!budget || direction === "buy" && (budget > u64(policy.maximumBuyAtoms) ||
      policy.exactBuyAtoms !== undefined && budget !== u64(policy.exactBuyAtoms))) return unavailable("invalid-budget");
  if (budget > u64((direction === "buy" ? balance.usdc : balance.xstock).availableAtoms)) {
    return unavailable("insufficient-balance");
  }

  const balanceSlot = u64(balance.slot) as Slot;
  const abortSignal = AbortSignal.any([signal, AbortSignal.timeout(6_000)]);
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
  const seenPackets = new Set<string>();
  const retryableRoute = new Set(["jupiter_no_route", "jupiter_missing_transaction", "jupiter_route_build_unavailable", "order_expired"]);
  const compatibleFallback = new Set([...retryableRoute, "inspection_failed", "simulation_evidence", "simulation_profile",
    "simulation_rpc_error", "policy_slippage", "policy_sale_output_unverified", "policy_sale_output_quoted"]);
  const outOfTime = () => now() >= deadline || signal.aborted;
  function markTemporary() { retryAt ??= now() + 450; }
  function freshCandidate(candidate: Candidate) {
    return fresh() && now() >= candidate.observedAt && now() < candidate.expiresAt;
  }

  async function get(request: JupiterQuoteRequest, withTaker: boolean, options?: Requote | "jupiterz", optional = false) {
    if (rateLimited || orderBudget.remaining <= 0 || !fresh() || outOfTime()) return null;
    const remainingBefore = orderBudget.remaining;
    const observedAt = now();
    const requestBudget = optional ? { ...orderBudget, remaining: 1, deadline: Math.min(deadline, now() + 900) } : orderBudget;
    const response = await orderGet(request, withTaker, options, { budget: requestBudget, optional, diagnostic: !ticket && !selected, shareOrder: !selected })
      .catch(() => ({ kind: "provider-failure", retryAt: now() + 450 } as const));
    // Injected readers may supply a single response without charging the shared transport budget.
    if (optional) orderBudget.remaining -= 1 - requestBudget.remaining;
    if (remainingBefore === orderBudget.remaining && !(response.kind === "rate-limited" && response.status === undefined)) {
      orderBudget.remaining--;
    }
    if (!optional && response.kind === "rate-limited") rateLimited = true;
    if (response.kind !== "response") {
      if (!optional && "retryAt" in response && response.retryAt !== undefined) retryAt = response.retryAt;
      const codes = { "rate-limited": "jupiter_rate_limited", "missing-credentials": "jupiter_missing_credentials",
        timeout: "jupiter_timeout", "provider-failure": "jupiter_provider_failure", "malformed-response": "jupiter_malformed_response" } as const;
      throw new CanaryReviewFailure(codes[response.kind], { metadata: { httpStatus: "status" in response ? response.status : undefined } });
    }
    const raw = response.body;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new CanaryReviewFailure("jupiter_malformed_response");
    const body = raw as Record<string, unknown>;
    return { raw: body, observedAt, status: response.status };
  }

  function validateOrderResponse(raw: Record<string, unknown>, status: number) {
    const providerErrorCode = typeof raw.errorCode === "number" ? raw.errorCode : undefined;
    const details = { metadata: { httpStatus: status, providerErrorCode } };
    if (isJupiterRouter(raw.router) && raw.transaction === "") {
      if (providerErrorCode === 1) throw new CanaryReviewFailure("insufficient_balance", details);
      if (raw.router === "jupiterz" && providerErrorCode === 3) {
        throw new CanaryReviewFailure("jupiter_route_build_unavailable", details);
      }
      if (providerErrorCode === 2 || providerErrorCode === 3) {
        throw new CanaryReviewFailure("jupiter_wallet_requirement", details);
      }
    }
    if (raw.errorCode == null && jupiterNoRoute(raw)) throw new CanaryReviewFailure("jupiter_no_route", details);
    if (status !== 200) throw new CanaryReviewFailure("jupiter_http_rejection", details);
    if (raw.errorCode != null || raw.error != null || raw.errorMessage != null) {
      throw new CanaryReviewFailure("jupiter_order_unavailable", details);
    }
  }

  function withSlippage(options?: Requote | "jupiterz"): Requote | "jupiterz" | undefined {
    const bps = slippageRequestBps(slippage);
    if (bps === undefined) return options;
    // An explicit Custom value is the Owner's selected tolerance and must be
    // sent exactly, including when a fallback pins discovery to JupiterZ.
    // JupiterZ's zero effective output tolerance for fixed RFQ packets is
    // validated separately from this requested value.
    if (typeof options === "string") {
      return { slippageBps: bps, excludeRouters: (["metis", "jupiterz", "dflow", "okx"] as const).filter(router => router !== options) };
    }
    return { ...options, slippageBps: bps };
  }

  function attempt(stage: RouteAttempt["stage"], options?: Requote | "jupiterz"): RouteAttempt {
    const requested = withSlippage(options);
    return { stage, router: null, result: "rejected", requestedSlippageBps: typeof requested === "object" ? requested.slippageBps ?? null : null,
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
    const safe = (value: unknown) => {
      const number = Number(value);
      return Number.isSafeInteger(number) && number >= 0 ? number : undefined;
    };
    try {
      // Auto keeps the temporary canary ceiling. An explicit custom value is
      // its own ceiling, so a provider can never silently widen it.
      return validatePlanningQuote(raw, request, taker,
        { ...policy, ...(canaryLimits ? {} : { maximumPriceImpactBps: Number.MAX_SAFE_INTEGER }),
          maximumSlippageBps: slippageCeilingBps(slippage, policy.maximumSlippageBps) }, requested);
    } catch (error) {
      const reason = error instanceof Error ? error.message : "";
      const returned = safe(raw.slippageBps);
      // JupiterZ RFQ packets have zero effective output tolerance, so their
      // own allowed value is zero rather than the requested or Auto ceiling.
      const limit = raw.router === "jupiterz" ? 0 : requested ?? slippageCeilingBps(slippage, policy.maximumSlippageBps);
      if (reason === "policy_slippage") throw new CanaryReviewFailure(reason, {
        metadata: { actual: returned, limit } });
      if (reason === "policy_price_impact" || reason === "policy_price_impact_invalid") throw new CanaryReviewFailure(reason, {
        metadata: { actual: safe(typeof raw.priceImpact === "number" ? Math.ceil(Math.abs(raw.priceImpact) * 100) : undefined),
          limit: policy.maximumPriceImpactBps } });
      if (reason === "policy_minimum_output") {
        const bps = returned ?? limit;
        let floor: bigint | undefined;
        let actual: bigint | undefined;
        try { floor = slippageFloor(u64(String(raw.outAmount)), bps); } catch { floor = undefined; }
        try { actual = u64(String(raw.otherAmountThreshold)); } catch { actual = undefined; }
        throw new CanaryReviewFailure(reason, { metadata: {
          actual: actual === undefined ? undefined : exactDiagnosticAmount(actual),
          limit: floor === undefined ? undefined : exactDiagnosticAmount(floor) } });
      }
      throw new CanaryReviewFailure("inspection_failed", { phase: "order-metadata", reason });
    }
  }

  async function inspect(inMint: TradeMint, outMint: TradeMint, atoms: bigint, stage: RouteAttempt["stage"], options?: Requote | "jupiterz", optional = false) {
    const request = { inputMint: inMint.mint, outputMint: outMint.mint, inputAtoms: String(atoms) };
    const observation = attempt(stage, options);
    const inspectionSignal = optional ? AbortSignal.any([signal, AbortSignal.timeout(1_250)]) : signal;
    try {
      const response = await get(request, true, withSlippage(options), optional);
      if (!response) return null;
      const { raw, observedAt, status } = response;
      if (isJupiterRouter(raw.router)) recordRoute(observation, raw);
      validateOrderResponse(raw, status);
      if (observation.router === null) recordRoute(observation, raw);
      if (typeof raw.transaction !== "string" || !raw.transaction) throw new CanaryReviewFailure("jupiter_missing_transaction");
      try {
        jupiterRequestId(raw.requestId);
      } catch {
        throw new CanaryReviewFailure("jupiter_invalid_request_id");
      }
      if (options && typeof options !== "string" &&
          (options.excludeRouter === observation.router || options.excludeRouters?.some(router => router === observation.router))) {
        throw new CanaryReviewFailure("jupiter_router_mismatch");
      }
      if (options === "jupiterz" && observation.router !== options) throw new CanaryReviewFailure("jupiter_router_mismatch");
      const packet = JSON.stringify([observation.router, request.inputMint, request.outputMint, request.inputAtoms, raw.transaction]);
      if (seenPackets.has(packet)) throw new CanaryReviewFailure("jupiter_duplicate_packet");
      const amounts = validateQuote(raw, request, balance.wallet, observation.requestedSlippageBps ?? undefined);
      const feeBps = integer(raw.feeBps, 0, 10_000);
      if (canaryLimits && feeBps > policy.maximumTradingRateBps) throw new CanaryReviewFailure("policy_trading_fee",
        { metadata: { actual: feeBps, limit: policy.maximumTradingRateBps } });
      // A non-managed fixed-output sale above the policy cap is terminal. The
      // D4-A managed sale is handled separately below so an over-cap quote can
      // continue into the bounded alternate search.
      seenPackets.add(packet);
      const inspected = await inspectJupiterDiagnosticOrder({ rpc, simulationRpc: rpc, managedRpc: rpc, raw, request,
        taker: balance.wallet, input: inMint, output: outMint, observedAt, now, planning: true, requestSignal: inspectionSignal });
      if ("phase" in inspected) throw new CanaryReviewFailure("inspection_failed", { phase: inspected.phase, reason: inspected.reason });
      const managed = "managedSimulation" in inspected ? inspected.managedSimulation : undefined;
      if (direction === "sell" && !(managedSale && managed) && u64(amounts.outputAtoms) > u64(policy.maximumSellOutputAtoms)) {
        throw new CanaryReviewFailure("policy_sell_volume", { metadata: {
          actual: exactDiagnosticAmount(amounts.outputAtoms), limit: exactDiagnosticAmount(policy.maximumSellOutputAtoms) } });
      }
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
      // Managed ExactIn instructions carry their own output floor. Bind that
      // floor rather than trusting a possibly looser provider threshold.
      const instructionMinimum = managed && "effects" in sim && sim.effects &&
        "authorizedMinimumOutputAtoms" in sim.effects && typeof sim.effects.authorizedMinimumOutputAtoms === "string"
        ? sim.effects.authorizedMinimumOutputAtoms : undefined;
      if (instructionMinimum !== undefined && u64(instructionMinimum) < u64(amounts.minimumOutputAtoms)) {
        throw new CanaryReviewFailure("policy_minimum_output", { metadata: {
          actual: exactDiagnosticAmount(instructionMinimum), limit: exactDiagnosticAmount(amounts.minimumOutputAtoms) } });
      }
      const authorizedMinimumOutputAtoms = instructionMinimum ?? amounts.minimumOutputAtoms;
      const metadata = jupiterNetworkCosts(raw);
      const fee = BigInt(metadata.signature.lamports!) + BigInt(metadata.priority.lamports!);
      if (canaryLimits && fee > BigInt(policy.maximumNetworkLamports)) throw new CanaryReviewFailure("policy_network_fee",
        { metadata: { actual: Number(fee), limit: policy.maximumNetworkLamports } });
      if ("available" in sim && !managed) {
        const message = Buffer.from(decodeV0Transaction(raw.transaction).messageBytes).toString("base64") as TransactionMessageBytesBase64;
        const networkFee = await rpc.getFeeForMessage(message, { commitment: "confirmed", minContextSlot: u64(sim.slot) as Slot })
          .send({ abortSignal: AbortSignal.any([inspectionSignal, AbortSignal.timeout(5_000)]) });
        if (u64(String(networkFee.context.slot)) < u64(sim.slot) || networkFee.value !== fee) {
          throw new CanaryReviewFailure("simulation_evidence", { reason: "unexpected-network-fee" });
        }
      }
      const rent = sim.status === "requires-funding" ? sim.rent : sim.effects.ata.rentLamports;
      if (canaryLimits && u64(rent) > BigInt(policy.maximumRentLamports)) throw new CanaryReviewFailure("policy_rent",
        { metadata: { actual: Number(rent), limit: policy.maximumRentLamports } });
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
      // A temporary canary policy may require a fixed sale output. Managed
      // ExactIn only enforces a floor, so reject it with a precise diagnostic
      // instead of mislabelling the failure as a missing simulation profile.
      // The Owner's D4-A managed-sale consent replaces that fixed-output rule
      // with a quoted-output cap enforced before approval.
      if (direction === "sell" && managedSale && managed) {
        const cap = u64(d4aManagedSaleAuthorization.maximumQuotedOutputAtoms);
        const quoted = u64(amounts.outputAtoms);
        const simulated = verified?.outputCreditAtoms;
        if (quoted > cap || simulated !== undefined && u64(simulated) > cap) {
          throw new CanaryReviewFailure("policy_sale_output_quoted", { metadata: {
            actual: exactDiagnosticAmount(quoted > cap ? quoted : simulated ?? "0"), limit: exactDiagnosticAmount(cap) } });
        }
      }
      if (direction === "sell" && policy.requireFixedSaleOutput && !(managedSale && managed) &&
          (amounts.router !== "jupiterz" || managed)) {
        throw new CanaryReviewFailure("policy_sale_output_unverified", { metadata: { actual: Number(amounts.outputAtoms),
          limit: Number(policy.maximumSellOutputAtoms) } });
      }
      const expiresAt = Math.min(balance.expiresAt, inspected.providerExpiresAt ?? Infinity, inspected.mintEvidenceValidUntil,
        observedAt + policy.freshnessMs);
      const candidate: Candidate = { ...disabled,
        profile: managed ? "managed-swap-v0" : stage === "funding" ? "jupiterz-native-funding-v0" : "jupiterz-investment-v0",
        router: amounts.router, route: observation.route, requestedSlippageBps: observation.requestedSlippageBps,
        returnedSlippageBps: amounts.slippageBps,
        priceImpactBps: Math.ceil(Math.abs(raw.priceImpact as number) * 100),
        priceImpactFavorable: (raw.priceImpact as number) > 0,
        simulatedOutputAtoms: verified?.outputCreditAtoms ?? null,
        verification: verified ? "simulated" : "conditional",
        inputMint: request.inputMint, outputMint: request.outputMint, inputAtoms: request.inputAtoms,
        expectedOutputAtoms: amounts.outputAtoms, minimumOutputAtoms: authorizedMinimumOutputAtoms,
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
    const previousRetry = retryAt;
    let best: Candidate | null = null;
    let options: Requote | "jupiterz" | undefined;
    const excluded = new Set<JupiterRouter>();
    for (let i = 0; i < 3 && !rateLimited && !outOfTime(); i++) {
      const before = attempts.length;
      const candidate = await inspect(inMint, outMint, atoms, stage, options);
      const row = attempts.length > before ? attempts.at(-1) : undefined;
      if (!row) break;
      if (candidate && freshCandidate(candidate) &&
          (stage !== "funding" || candidate.verification === "simulated" && candidate.nativeOutput &&
            candidate.costs.sponsorship === "fully-sponsored")) {
        best = best ? prefer(best, candidate) : candidate;
        if (best.verification === "simulated") {
          retryAt = previousRetry;
          return best;
        }
      }
      const code = row.diagnostic?.code;
      if (code === "jupiter_duplicate_packet") {
        markTemporary();
        break;
      }
      const walletRequirement = code === "jupiter_wallet_requirement" && isJupiterRouter(row.router);
      if (code && (!compatibleFallback.has(code) && !walletRequirement || row.diagnostic?.reason === "order-intent-mismatch")) {
        if (!["jupiter_rate_limited", "jupiter_timeout", "jupiter_provider_failure"].includes(code)) retryAt = previousRetry;
        break;
      }
      if (code && retryableRoute.has(code)) markTemporary();
      if (isJupiterRouter(row.router) && code !== "order_expired" && !row.diagnostic?.reason?.startsWith("expired-")) {
        if (excluded.has(row.router)) break;
        excluded.add(row.router);
      }
      if (stage === "funding" && options !== "jupiterz" && !excluded.has("jupiterz")) {
        options = "jupiterz";
      } else if (code === "policy_sale_output_quoted" && !excluded.has("jupiterz")) {
        // The approved bounded alternate for an over-cap managed sale is the
        // RFQ leg, not a generic re-quote against an excluded router.
        options = "jupiterz";
      } else if (excluded.size > 0) {
        const [first] = excluded;
        options = excluded.size === 1 ? { excludeRouter: first } : { excludeRouters: [...excluded] };
      } else if (row.router === "unknown" && options !== "jupiterz") {
        options = "jupiterz";
      } else if (i === 0) {
        // The coordinator paces rediscovery after absent, quote-only, or expired routes.
        options = undefined;
      } else break;
    }
    return best && freshCandidate(best) ? best : null;
  }

  async function indicative(request: JupiterQuoteRequest, stage: "valuation" | "funding") {
    const options = withSlippage(undefined) as Requote | undefined;
    for (let i = 0; i < 2; i++) {
      const observation = attempt(stage, options);
      try {
        const response = await get(request, false, options);
        if (!response) return null;
        const { raw, observedAt, status } = response;
        recordRoute(observation, raw);
        validateOrderResponse(raw, status);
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
        if (rateLimited) return null;
        if (observation.diagnostic.code === "jupiter_no_route" || observation.diagnostic.code === "order_expired") {
          markTemporary();
          continue;
        }
        return null;
      }
    }
    return null;
  }

  const nativeRates = new Map<string, Awaited<ReturnType<typeof indicative>>>();
  async function nativeRate(order: Candidate) {
    const cost = order.costs.netNativeConsumptionLamports;
    if (cost === "0") return null;
    // A valuation admitted under general (permissive) planning must never be
    // reused by a stricter protected ticket sharing the same reader.
    const key = JSON.stringify([native.mint, usdc.mint, cost, policy.maximumSlippageBps,
      slippageRequestBps(slippage) ?? "auto", policy.requoteSlippageBps,
      canaryLimits ? policy.maximumPriceImpactBps : "general", policy.maximumTradingRateBps,
      policy.maximumNetworkLamports, policy.maximumRentLamports, policy.freshnessMs]);
    const cached = nativeValuations?.get(key);
    if (cached && now() < cached.cacheUntil) return { rate: cached.rate, expiresAt: Math.min(balance.expiresAt, cached.expiresAt) };
    if (!nativeRates.has(cost)) {
      const result = await indicative({ inputMint: native.mint, outputMint: usdc.mint, inputAtoms: cost }, "valuation");
      nativeRates.set(cost, result);
      if (result && nativeValuations) {
        if (nativeValuations.size >= 32) nativeValuations.delete(nativeValuations.keys().next().value!);
        nativeValuations.set(key, { ...result, cacheUntil: Math.min(result.expiresAt, now() + 2_000) });
      }
    }
    const result = nativeRates.get(cost);
    return result && now() < result.expiresAt ? result : null;
  }

  async function compareSponsorship(first: Candidate, inMint: TradeMint, outMint: TradeMint, atoms: bigint, stage: RouteAttempt["stage"], reference: Awaited<ReturnType<typeof nativeRate>>) {
    if (stage === "funding" || first.costs.sponsorship === "fully-sponsored" ||
        first.costs.netNativeConsumptionLamports === "0" || rateLimited || !reference || !freshCandidate(first)) return first;
    const rejected = attempts.filter(row => row.stage === stage && row.result === "rejected")
      .flatMap(row => isJupiterRouter(row.router) ? [row.router] : []);
    const excluded = [...new Set([...rejected, ...(isJupiterRouter(first.router) ? [first.router] : [])])];
    if (excluded.length >= 4) return first;
    const other = await inspect(inMint, outMint, atoms, stage, excluded.length === 1
      ? { excludeRouter: excluded[0] } : { excludeRouters: excluded }, true);
    if (!other || other.verification !== "simulated" || other.costs.sponsorship !== "fully-sponsored") return first;
    if (!freshCandidate(first)) return other;
    const pairs = [[u64(first.minimumOutputAtoms), u64(other.minimumOutputAtoms)],
      [u64(first.expectedOutputAtoms), u64(other.expectedOutputAtoms)]];
    if (pairs.every(([a, b]) => b >= a)) return other;
    // The protected and expected output can each fall by at most 1%, and
    // only when the independently valued saving covers both differences.
    if (pairs.some(([a, b]) => b * BigInt(100) < a * BigInt(99))) return first;
    if (!freshCandidate(other)) return first;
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

  const failed = (reason: UnavailableReason) => unavailable(rateLimited ? "rate-limited" : reason);
  const original = await candidates(input, output, budget, "investment");
  if (!fresh() || outOfTime()) {
    if (fresh()) markTemporary();
    return unavailable("stale-evidence");
  }
  async function suggest(primary: Candidate) {
    if (direction !== "buy" || primary.costs.sponsorship === "fully-sponsored" || rateLimited ||
        (!searchSponsored && alternativeInputAtoms === undefined) || !freshCandidate(primary)) return;
    const amount = alternativeInputAtoms !== undefined ? u64(alternativeInputAtoms) :
      [budget * BigInt(2), u64(balance.usdc.availableAtoms), u64(policy.maximumBuyAtoms)]
        .reduce((lowest, value) => value < lowest ? value : lowest);
    if ((alternativeInputAtoms === undefined ? amount > budget : amount > zero && amount !== budget) &&
        amount <= u64(balance.usdc.availableAtoms) && amount <= u64(policy.maximumBuyAtoms)) {
      const result = await inspect(input, output, amount, "alternative", undefined, true);
      if (result?.verification === "simulated" && result.costs.sponsorship === "fully-sponsored") alternative = result;
    }
  }
  async function direct(order: Candidate, atoms: bigint, stage: "investment" | "requote"): Promise<InvestmentPlan> {
    const reference = await nativeRate(order);
    if (selected && order.costs.netNativeConsumptionLamports !== "0" && !reference) return failed("provider-temporary");
    if (!freshCandidate(order)) {
      markTemporary();
      return unavailable("stale-evidence");
    }
    // Optional pricing cannot consume the remaining usable lifetime of the primary terms.
    const hasHeadroom = () => Math.min(order.expiresAt, reference?.expiresAt ?? Infinity, deadline) - now() >= 3_000;
    const candidate = hasHeadroom() ? await compareSponsorship(order, input, output, atoms, stage, reference) : order;
    if (hasHeadroom()) await suggest(candidate);
    const rate = candidate === order ? reference : null;
    if (!freshCandidate(candidate) || rate && now() >= rate.expiresAt) {
      markTemporary();
      return unavailable("stale-evidence");
    }
    select(candidate);
    return { ...shared(), kind: candidate.costs.sponsorship === "fully-sponsored" ? "direct-sponsored" : "direct-user-funded",
      investment: { ...candidate, verification: "simulated" },
      terms: terms(candidate, null, candidate.costs.residualLamports, rate?.rate),
      expiresAt: Math.min(candidate.expiresAt, rate?.expiresAt ?? Infinity) };
  }
  if (!original) return failed(attempts.at(-1)?.diagnostic?.code === "insufficient_balance" ? "insufficient-balance" : "no-supported-route");
  if (original.verification === "simulated") return direct(original, budget, "investment");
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
  if (reduced.verification === "simulated") return direct(reduced, budget - fundingAtoms, "requote");
  const revisedShortfall = u64(reduced.costs.additionalLamports);
  const revisedMargin = fundingMargin(revisedShortfall);
  if (credited < revisedShortfall + revisedMargin) return unavailable("insufficient-funding-output");
  const residual = String(nativeBalance + credited - u64(reduced.costs.netNativeConsumptionLamports));
  const reference = selected ? await indicative({ inputMint: native.mint, outputMint: usdc.mint,
    inputAtoms: funding.minimumOutputAtoms }, "valuation") : null;
  if (!freshCandidate(funding) || !freshCandidate(reduced)) return unavailable("stale-evidence");
  if (selected && !reference) return failed("provider-temporary");
  if (Math.min(funding.expiresAt, reduced.expiresAt, reference?.expiresAt ?? Infinity, deadline) - now() >= 3_000) await suggest(reduced);
  if (!freshCandidate(funding) || !freshCandidate(reduced) || reference && now() >= reference.expiresAt) {
    markTemporary();
    return unavailable("stale-evidence");
  }
  select(funding, reference?.rate);
  return { ...shared(), kind: "funding-required", investment: { ...reduced, verification: "conditional" },
    funding: { ...funding, verification: "simulated" }, marginLamports: String(revisedMargin), projectedResidualLamports: residual,
    terms: terms(reduced, funding, residual),
    expiresAt: Math.min(reduced.expiresAt, funding.expiresAt, reference?.expiresAt ?? Infinity) };
}
