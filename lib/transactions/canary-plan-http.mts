import { createRequestLimit, privateHeaders } from "../portfolio/api.mts";
import { u64 } from "./amounts.mts";
import { canaryReviewFailure, readCanaryReviewDiagnostic } from "./canary-review-diagnostics.mts";
import type { InvestmentPlan } from "./investment-plan.mts";
import { canaryAsset, type createCanaryReader } from "./mainnet-canary.mts";
import { readSlippageSetting, type SlippageSetting } from "./slippage-settings.mts";

const allow = createRequestLimit();
const authFailures = new Set(["authentication_failed", "session_expired", "session_changed",
  "wallet_not_associated", "wallet_association_unavailable", "wallet_selection_mismatch"]);

type PlanRuntime = {
  config: { capabilities: { balances: boolean; orders: boolean } };
  reader: Pick<ReturnType<typeof createCanaryReader>, "authorize" | "planInvestment"> & Partial<Pick<ReturnType<typeof createCanaryReader>, "planTicket">>;
};

function presentPlan(plan: InvestmentPlan, presentedAt: number) {
  const summary = {
    classification: plan.kind,
    totalUsdcBudgetAtoms: plan.totalUsdcBudgetAtoms,
    eligibleForExecution: false,
    presentedAt,
    orderRequests: plan.orderRequests,
    attempts: plan.attempts.map(({ router, stage, result, diagnostic, route, requestedSlippageBps, returnedSlippageBps }) => ({
      router, stage, result, route, requestedSlippageBps, returnedSlippageBps, diagnostic: readCanaryReviewDiagnostic(diagnostic),
    })),
    alternative: plan.optionalAlternative && plan.optionalAlternative.expiresAt > presentedAt ? {
      investmentUsdcAtoms: plan.optionalAlternative.inputAtoms,
      expectedOutputAtoms: plan.optionalAlternative.expectedOutputAtoms,
      minimumOutputAtoms: plan.optionalAlternative.minimumOutputAtoms,
      expiresAt: plan.optionalAlternative.expiresAt,
    } : null,
  } as const;
  if (plan.kind === "unavailable") return { ...summary, reason: plan.reason, failure: plan.failure, terms: null };
  const { investment, terms } = plan;
  const { tradingFee } = terms;
  return { ...summary, terms: {
    router: investment.router, route: investment.route, profile: investment.profile, verification: investment.verification,
    investmentUsdcAtoms: investment.inputAtoms, expectedOutputAtoms: investment.expectedOutputAtoms,
    minimumOutputAtoms: investment.minimumOutputAtoms, simulatedOutputAtoms: investment.simulatedOutputAtoms,
    requestedSlippageBps: investment.requestedSlippageBps, returnedSlippageBps: investment.returnedSlippageBps,
    priceImpactBps: investment.priceImpactBps, priceImpactFavorable: investment.priceImpactFavorable, observedAt: investment.observedAt,
    nativeCosts: { signature: investment.costs.signature, priority: investment.costs.priority, setup: investment.costs.setup,
      temporaryFunding: investment.costs.temporaryFunding, temporaryRefund: investment.costs.temporaryRefund,
      reportedSetupLamports: investment.costs.reportedSetupLamports, upfrontLamports: investment.costs.upfrontLamports,
      requiredLamports: investment.costs.nativeRequiredLamports, additionalLamports: investment.costs.additionalLamports },
    quantityScale: terms.quantityScale,
    tradingFee: { rateBps: tradingFee.rateBps, feeMint: tradingFee.feeMint,
      platformRateBps: tradingFee.platformRateBps, platformAtoms: tradingFee.platformAtoms, totalAtoms: tradingFee.totalAtoms },
    sponsorship: terms.sponsorship, accountSetupPayer: investment.costs.setup.payer,
    accountSetupUsdcAtoms: terms.accountSetupUsdcAtoms,
    additionalNetworkCostUsdcAtoms: terms.additionalNetworkCostUsdcAtoms,
    userNativeCostUsdcAtoms: terms.userNativeCostUsdcAtoms,
    userNativeCostLamports: investment.costs.netNativeConsumptionLamports,
    fundingConversionUsdcAtoms: plan.kind === "funding-required" ? plan.funding.inputAtoms : "0",
    fundingRouter: plan.kind === "funding-required" ? plan.funding.router : null,
    fundingMinimumLamports: plan.kind === "funding-required" ? plan.funding.minimumOutputAtoms : null,
    fundingVerification: plan.kind === "funding-required" ? plan.funding.verification : null,
    fundingTradingFeeBps: plan.kind === "funding-required" ? plan.funding.costs.tradingFee.rateBps : null,
    residualNetworkReserveUsdcAtoms: terms.residualNetworkReserveUsdcAtoms,
    valuationSource: terms.valuationSource, expiresAt: plan.expiresAt,
  } };
}

export type CanaryPlanDiagnostics = ReturnType<typeof presentPlan>;

export async function handleCanaryPlan(
  request: Request, token: string | undefined, load: () => Promise<PlanRuntime | null> | null,
  now = Date.now, ticket = false,
) {
  const json = (body: unknown, status: number) => Response.json(body, { status, headers: privateHeaders });
  const url = new URL(request.url);
  const origin = request.headers.get("origin");
  const length = Number(request.headers.get("content-length"));
  if (request.method !== "POST" || url.search || (origin !== null && origin !== url.origin) ||
      request.headers.get("sec-fetch-site") !== "same-origin" ||
      request.headers.get("content-type") !== "application/json" || !Number.isSafeInteger(length) ||
      length <= 0 || length > 1024) return json({ error: "invalid_request" }, 400);
  if (!token) return json({ error: "unauthorized" }, 401);

  let wallet: string, inputAtoms: string, alternativeInputAtoms: string | undefined, direction: "buy" | "sell", slippage: SlippageSetting;
  try {
    const body = await request.json();
    if (!body || typeof body !== "object" || Array.isArray(body) ||
        Object.keys(body).some(key => !(ticket ? ["wallet", "assetId", "inputAtoms", "direction", "slippage"] : ["wallet", "assetId", "inputAtoms", "alternativeInputAtoms", "slippage"]).includes(key)) ||
        typeof body.wallet !== "string" || body.wallet.length > 44 || body.assetId !== canaryAsset.assetId ||
        (ticket && body.direction !== "buy" && body.direction !== "sell") || !u64(body.inputAtoms) || (body.alternativeInputAtoms !== undefined && !u64(body.alternativeInputAtoms))) {
      return json({ error: "invalid_request" }, 400);
    }
    slippage = readSlippageSetting(body.slippage);
    ({ wallet, inputAtoms, alternativeInputAtoms, direction } = body);
  } catch {
    return json({ error: "invalid_request" }, 400);
  }
  let runtime;
  try {
    runtime = await load();
  } catch {
    return json({ error: "unavailable" }, 503);
  }
  if (!runtime?.config.capabilities.orders || !runtime.config.capabilities.balances) return json({ error: "unavailable" }, 404);

  let identity;
  try {
    identity = await runtime.reader.authorize(token, wallet);
  } catch {
    return json({ error: "unauthorized" }, 401);
  }
  if (!allow(identity.userId)) return json(ticket ? { error: "rate_limited" } : { error: "rate_limited", diagnostic: { code: "review_rate_limited" } }, 429);
  try {
    if (ticket) {
      const result = await runtime.reader.planTicket?.(token, wallet, direction, inputAtoms, request.signal, slippage);
      if (identity.expiresAt * 1000 <= now()) return json({ error: "unauthorized" }, 401);
      return result ? json(result, 200) : json({ error: "unavailable" }, 404);
    }
    const plan = await runtime.reader.planInvestment(token, wallet, "buy", inputAtoms, alternativeInputAtoms, request.signal, slippage);
    const presentedAt = now();
    if (identity.expiresAt * 1000 <= presentedAt) return json({ error: "unauthorized" }, 401);
    if (plan.kind !== "unavailable" && plan.expiresAt <= presentedAt) {
      return json({ error: "plan_unavailable", diagnostic: { code: "order_expired" } }, 422);
    }
    return json(presentPlan(plan, presentedAt), 200);
  } catch (error) {
    const diagnostic = canaryReviewFailure(error, "unexpected_review_failure");
    if (authFailures.has(diagnostic.code) || identity.expiresAt * 1000 <= now()) return json({ error: "unauthorized" }, 401);
    console.warn(JSON.stringify({ event: "canary_plan_failed", ...diagnostic }));
    return json(ticket ? { error: "plan_unavailable" } : { error: "plan_unavailable", diagnostic }, 422);
  }
}
