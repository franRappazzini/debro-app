import { presentInvestment } from "./investment-presentation.mts";
import { address, createSolanaRpc, type Slot } from "@solana/kit";
import { createIdentityVerifier } from "../auth/identity.mts";
import { verifiedAssets } from "../market-data/verified-assets.mts";
import { assertRpcNetwork, walletNetworks } from "../portfolio/networks.mts";
import { createWalletResolver } from "../portfolio/wallets.mts";
import { tokenPrograms } from "../xstocks/catalog.mts";
import { clockAddress, mintQuantityRatio, readMintClock } from "../xstocks/mint-amounts.mts";
import { CanaryReviewFailure, exactDiagnosticAmount, lastMeaningfulDiagnostic, readCanaryReviewDiagnostic, type CanaryReviewDiagnostic } from "./canary-review-diagnostics.mts";
import { digest, canonicalDigest } from "./reconciliation.mts";
import { integer, u64 } from "./amounts.mts";
import { inspectJupiterDiagnosticOrder, inspectMintAtSlot, readOrderTokenAccount, takerTokenAddress } from "./jupiter-order-inspection.mts";
import { createJupiterDiagnosticOrderGet } from "./jupiter-quote-transport.mts";
import { jupiterNetworkCosts, jupiterRequestId } from "./jupiter-contract.mts";
import { planInvestment as planManagedInvestment, type InvestmentPlanningPolicy, type NativeValuations, type VerifiedInvestmentOrder } from "./investment-plan.mts";
import { checkExecutionOrder, d4aAuthorization, d4aInvestmentPolicy, d4aManagedSaleAuthorization,
  proposedInvestmentPolicy, type ExecutionAuthorization, type InvestmentExecutionPolicy,
  type InvestmentLeg } from "./investment-execution-policy.mts";
import type { ResolvedTransaction } from "./wire.mts";
import { usdcEquivalent, type ExactUsdc } from "./investment-costs.mts";
import { SOL_FEE_MINT } from "./jupiter-economics.mts";
import { decimalAmount } from "../xstocks/mint-amounts.mts";
import { validatedInvestmentDisplay } from "./investment-preview.mts";
import { verifyInvestmentTokenSnapshot } from "./jupiter-simulation.mts";
import { slippageCeilingBps, type SlippageSetting } from "./slippage-settings.mts";
import type { RefreshedSimulation } from "./canary-consent.mts";

const network = walletNetworks.mainnet;
const asset = verifiedAssets.find(row => row.assetId === "aaplx")!;
const usdc = { mint: network.usdcMint, tokenProgram: network.usdcProgram, decimals: network.usdcDecimals };
const diagnosticWallet = "mai4UpkXtgnufcY2ttbBdbaLnxE1ySCMvFyoW7vzNft";

export const canaryAsset = asset;

// Live and synthetic validation profiles are intentionally disjoint.
export const liveCanaryProfile = "mainnet-jupiterz-sponsored-v1";

export const canaryPolicy = Object.freeze({
  version: "gecko-mainnet-draft-2",
  maximumBuyAtoms: "10000000", campaignCapitalAtoms: "10000000", maximumSettledVolumeUsdcAtoms: "22000000",
  maximumOrders: 2, maximumSlippageBps: 0, maximumPriceImpactBps: 150, maximumTradingRateBps: 125,
  maximumSponsorNetworkLamports: 18_000, maximumRentLamports: 1_559_560, freshnessMs: 30_000,
  maximumAuthorizationMs: 30 * 60_000,
  asset: asset.mint, router: "jupiterz", maximumUnresolved: 1, maximumTakerSolDebitLamports: "0",
  approved: false, approval: false, reservation: false, signing: false, execution: false, deposits: false, withdrawals: false,
} as const);

/**
 * A canary policy rejection is the actionable cause even when a later
 * fallback attempt fails for a generic transport reason. Prefer the most
 * specific policy diagnostic over the last attempt.
 */
const specificCanaryCodes = new Set<string>([
  "policy_sale_output_quoted", "policy_sale_output_unverified", "policy_sell_volume", "policy_buy_amount", "policy_price_impact",
  "policy_price_impact_invalid", "policy_minimum_output", "policy_trading_fee", "policy_network_fee",
  "policy_rent", "policy_slippage",
]);
export function primaryCanaryDiagnostic(attempts: readonly { diagnostic?: CanaryReviewDiagnostic }[]) {
  // The managed quoted-output cap is the actionable cause of the whole search,
  // independent of later fallback outcomes. Preserve the first one even when a
  // later attempt reports another policy refusal or transport failure.
  const managedCap = attempts.find(attempt => attempt.diagnostic?.code === "policy_sale_output_quoted")?.diagnostic;
  if (managedCap) return managedCap;
  return attempts.find(attempt => attempt.diagnostic && specificCanaryCodes.has(attempt.diagnostic.code))?.diagnostic
    ?? lastMeaningfulDiagnostic(attempts);
}

type AttemptLike = { router: string | null; stage: string; result: string; diagnostic?: CanaryReviewDiagnostic;
  route: readonly { label: string; bps: number | null }[]; requestedSlippageBps: number | null; returnedSlippageBps: number | null };

/** Route attempts projected onto the closed diagnostic vocabulary. */
function sanitizedAttempts(attempts: readonly AttemptLike[]) {
  return attempts.map(({ router, stage, result, diagnostic, route, requestedSlippageBps, returnedSlippageBps }) => ({
    router, stage, result, route, requestedSlippageBps, returnedSlippageBps, diagnostic: readCanaryReviewDiagnostic(diagnostic),
  }));
}

const previewPlanningPolicy: InvestmentPlanningPolicy = Object.freeze({
  maximumBuyAtoms: canaryPolicy.maximumBuyAtoms,
  maximumSellOutputAtoms: String(BigInt(canaryPolicy.maximumSettledVolumeUsdcAtoms) - BigInt(canaryPolicy.campaignCapitalAtoms)),
  maximumSlippageBps: 100, requoteSlippageBps: 50, maximumPriceImpactBps: canaryPolicy.maximumPriceImpactBps,
  maximumTradingRateBps: canaryPolicy.maximumTradingRateBps, maximumNetworkLamports: canaryPolicy.maximumSponsorNetworkLamports,
  maximumRentLamports: canaryPolicy.maximumRentLamports, freshnessMs: canaryPolicy.freshnessMs,
  fundingCapAtoms: "250000", fundingMarginCapLamports: "50000",
});

function utcAuthorizationTime(value: string | undefined, parsed: number) {
  return value !== undefined && Number.isFinite(parsed) &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/u.test(value) &&
    new Date(parsed).toISOString() === (value.includes(".") ? value : value.replace(/Z$/u, ".000Z"));
}

export function readCanaryConfiguration(env: Readonly<Record<string, string | undefined>>) {
  if (env.DEBRO_ENVIRONMENT === undefined && env.VERCEL_GIT_COMMIT_REF !== "gecko-mainnet" &&
      env.NEXT_PUBLIC_DEBRO_CANARY !== "true") return null;
  if (env.DEBRO_ENVIRONMENT !== "gecko-mainnet" || env.VERCEL_ENV !== "preview" ||
      env.VERCEL_GIT_COMMIT_REF !== "gecko-mainnet" || env.DEBRO_CANARY_NETWORK !== "mainnet" ||
      !["true", "false"].includes(env.DEBRO_CANARY_READ_ONLY ?? "") || env.NEXT_PUBLIC_DEBRO_CANARY !== "true") throw new Error("invalid-canary-environment");
  function required(name: string) {
    const value = env[name];
    if (!value?.trim() || value !== value.trim()) throw new Error(`missing-canary-configuration:${name}`);
    return value;
  }
  const endpoint = (name: string, protocol: string) => {
    const url = new URL(required(name));
    if (url.protocol !== protocol || !url.hostname || url.hash ||
        (protocol === "https:" && (url.username || url.password)) ||
        (protocol === "postgresql:" && (!url.username || !url.password || url.pathname.length < 2 ||
          !["require", "verify-full"].includes(url.searchParams.get("sslmode") ?? "")))) {
      throw new Error(`invalid-canary-endpoint:${name}`);
    }
    return url.href;
  };
  const rpcUrl = endpoint("DEBRO_CANARY_RPC_URL", "https:");
  if (new URL(rpcUrl).hostname.endsWith(".solana.com")) throw new Error("dedicated-canary-rpc-required");
  const databaseUrl = endpoint("DEBRO_CANARY_DATABASE_URL", "postgresql:");
  const appId = required("DEBRO_CANARY_PRIVY_APP_ID");
  const clientId = required("NEXT_PUBLIC_PRIVY_CLIENT_ID");
  if (required("NEXT_PUBLIC_PRIVY_APP_ID") !== appId) throw new Error("canary-privy-app-mismatch");
  const enabled = (name: string) => {
    const value = env[`DEBRO_CANARY_ENABLE_${name}`];
    if (value !== undefined && value !== "true" && value !== "false") throw new Error("invalid-canary-capability");
    return value === "true";
  };
  const capabilities = { balances: enabled("BALANCES"), orders: enabled("ORDERS"), harness: enabled("SIGNING_HARNESS"),
    approval: enabled("APPROVAL"), reservations: enabled("RESERVATIONS"), signing: enabled("SIGNING"), execution: enabled("EXECUTION"),
    deposits: enabled("DEPOSITS"), withdrawals: enabled("WITHDRAWALS") };
  const financial = capabilities.approval || capabilities.reservations || capabilities.signing || capabilities.execution;
  const authorizationFrom = Date.parse(env.DEBRO_CANARY_AUTHORIZATION_FROM ?? "");
  const authorizationUntil = Date.parse(env.DEBRO_CANARY_AUTHORIZATION_UNTIL ?? "");
  const executionPolicy = [d4aInvestmentPolicy, proposedInvestmentPolicy]
    .find(policy => policy.version === env.DEBRO_CANARY_POLICY_VERSION) ?? null;
  const activePolicy = executionPolicy ?? canaryPolicy;
  if (capabilities.deposits || capabilities.withdrawals || (financial &&
      (!activePolicy.approved || env.DEBRO_CANARY_READ_ONLY !== "false" ||
        env.DEBRO_CANARY_POLICY_VERSION !== activePolicy.version || !capabilities.balances ||
        !Number.isFinite(authorizationFrom) || !Number.isFinite(authorizationUntil) ||
        authorizationUntil <= authorizationFrom || authorizationUntil - authorizationFrom > activePolicy.maximumAuthorizationMs))) {
    throw new Error("canary-financial-capability-unapproved");
  }
  if (financial && executionPolicy === d4aInvestmentPolicy &&
      (!capabilities.orders || capabilities.harness || env.DEBRO_CANARY_AUDIT_ACCESS !== "protected-owner-only" ||
        !/^[a-f0-9]{40}$/u.test(env.VERCEL_GIT_COMMIT_SHA ?? "") ||
        env.VERCEL_GIT_COMMIT_SHA !== env.APPROVED_GECKO_MAINNET_SHA ||
        !utcAuthorizationTime(env.DEBRO_CANARY_AUTHORIZATION_FROM, authorizationFrom) ||
        !utcAuthorizationTime(env.DEBRO_CANARY_AUTHORIZATION_UNTIL, authorizationUntil))) {
    throw new Error("invalid-d4a-authorization");
  }
  if (!activePolicy.approved && env.DEBRO_CANARY_READ_ONLY !== "true") throw new Error("canary-read-only-required");
  if (capabilities.orders && !capabilities.balances) throw new Error("canary-balances-required");
  const appSecret = required("DEBRO_CANARY_PRIVY_APP_SECRET");
  const jupiterApiKey = required("DEBRO_CANARY_JUPITER_API_KEY");
  const coinGeckoApiKey = required("DEBRO_CANARY_COINGECKO_API_KEY");
  if (Object.keys(env).some(name => name.startsWith("DEBRO_CANARY_ENABLE_") &&
      !["BALANCES", "ORDERS", "SIGNING_HARNESS", "APPROVAL", "RESERVATIONS", "SIGNING", "EXECUTION", "DEPOSITS", "WITHDRAWALS"]
        .some(capability => name === `DEBRO_CANARY_ENABLE_${capability}`) &&
      env[name] !== "false" && env[name] !== undefined) ||
      appSecret === env.PRIVY_APP_SECRET ||
      databaseUrl === env.DATABASE_URL || jupiterApiKey === env.JUPITER_API_KEY ||
      coinGeckoApiKey === env.COINGECKO_API_KEY) throw new Error("mixed-canary-configuration");
  const ownerId = required("DEBRO_CANARY_OWNER_ID");
  const wallet = address(required("DEBRO_CANARY_WALLET"));
  if (!/^did:privy:[a-z0-9]+$/u.test(ownerId) || wallet === diagnosticWallet) throw new Error("invalid-canary-identity");
  return { environment: "gecko-mainnet", network: "mainnet", ownerId, wallet, appId, appSecret, clientId, capabilities, authorizationFrom, authorizationUntil,
    rpcUrl, databaseUrl, jupiterApiKey, coinGeckoApiKey, executionPolicy } as const;
}

export function availableInvestmentAtoms(balance: string, reserved: string, percentage = 100) {
  const available = u64(balance) - u64(reserved);
  return String((available < BigInt(0) ? BigInt(0) : available) * BigInt(integer(percentage, 0, 100)) / BigInt(100));
}

function checked<T>(code: CanaryReviewDiagnostic["code"], read: () => T): T {
  try { return read(); } catch { throw new CanaryReviewFailure(code); }
}

function policyFailure(code: CanaryReviewDiagnostic["code"], actual: number | bigint | string, limit: number | bigint | string) {
  return new CanaryReviewFailure(code, { metadata: { actual: exactDiagnosticAmount(actual), limit: exactDiagnosticAmount(limit) } });
}

function numeric(value: unknown) {
  return typeof value === "number" ? value : undefined;
}

function payerIsTaker(payer: unknown, taker: string) {
  return typeof payer === "string" ? Number(payer === taker) : undefined;
}

function routerReason(router: unknown) {
  return router === "metis" || router === "jupiterz" || router === "dflow" || router === "okx" ? router : undefined;
}

type Configuration = NonNullable<ReturnType<typeof readCanaryConfiguration>>;
type CanaryRpc = Parameters<typeof planManagedInvestment>[0]["rpc"];
type Reservations = (input: { environment: "gecko-mainnet"; network: "mainnet"; account: string; observedAt: number }) => Promise<string>;

export function createCanaryReader(config: Configuration, heldAtoms: Reservations, {
  rpc = createSolanaRpc(config.rpcUrl), now = Date.now, latestFinalizedSlot = async () => null,
  verify = createIdentityVerifier({ appId: config.appId, appSecret: config.appSecret }),
  associated = createWalletResolver({ appId: config.appId, appSecret: config.appSecret }),
  orderGet = createJupiterDiagnosticOrderGet(config.wallet, { apiKey: () => config.jupiterApiKey }),
}: {
  rpc?: CanaryRpc;
  now?: () => number;
  latestFinalizedSlot?: (wallet: string) => Promise<Slot | null>;
  verify?: ReturnType<typeof createIdentityVerifier>;
  associated?: ReturnType<typeof createWalletResolver>;
  orderGet?: ReturnType<typeof createJupiterDiagnosticOrderGet>;
} = {}) {
  if (typeof window !== "undefined") throw new Error("canary-server-only");
  const nativeValuations: NativeValuations = new Map();
  async function authorize(token: string, selectedWallet: string) {
    const observedAt = now();
    const identity = await verify(token).catch(() => null);
    if (!identity?.sessionId || identity.userId !== config.ownerId ||
        !Number.isSafeInteger(identity.expiresAt)) throw new CanaryReviewFailure("authentication_failed");
    if (identity.expiresAt * 1000 <= observedAt) throw new CanaryReviewFailure("session_expired");
    if (selectedWallet !== config.wallet) throw new CanaryReviewFailure("wallet_selection_mismatch");
    const wallets = await associated(identity.userId).catch(() => { throw new CanaryReviewFailure("wallet_association_unavailable"); });
    if (!wallets.includes(config.wallet)) throw new CanaryReviewFailure("wallet_not_associated");
    if (identity.expiresAt * 1000 <= now()) throw new CanaryReviewFailure("session_expired");
    return identity;
  }
  async function balance(token: string, selectedWallet: string, requestSignal?: AbortSignal) {
    if (!config.capabilities.balances) throw new Error("canary-balances-disabled");
    const observedAt = now();
    const identity = await authorize(token, selectedWallet);
    const abortSignal = requestSignal ? AbortSignal.any([requestSignal, AbortSignal.timeout(6000)]) : AbortSignal.timeout(6000);
    await assertRpcNetwork(rpc, network, abortSignal).catch(() => { throw new CanaryReviewFailure("balance_network"); });
    const minContextSlot = await latestFinalizedSlot(config.wallet).catch(() => { throw new CanaryReviewFailure("db_balance_slot"); });
    const legs = [usdc, asset];
    const atas = await Promise.all(legs.map(leg => takerTokenAddress(config.wallet, leg)));
    const parsed = await rpc.getMultipleAccounts([...atas, ...legs.map(leg => address(leg.mint)), address(clockAddress)],
      { encoding: "jsonParsed", commitment: "finalized", minContextSlot: minContextSlot ?? undefined }).send({ abortSignal })
      .catch(() => { throw new CanaryReviewFailure("balance_accounts"); });
    if (parsed.value.length !== 5 || (minContextSlot !== null && parsed.context.slot < minContextSlot)) throw new CanaryReviewFailure("balance_accounts");
    const clock = checked("mint_evidence", () => readMintClock(parsed.value[4], parsed.context.slot, now()));
    const binary = await rpc.getMultipleAccounts(atas, { encoding: "base64", commitment: "finalized", minContextSlot: parsed.context.slot }).send({ abortSignal })
      .catch(() => { throw new CanaryReviewFailure("balance_accounts"); });
    if (binary.value.length !== 2 || binary.context.slot < parsed.context.slot) throw new CanaryReviewFailure("balance_accounts");
    const balances = await Promise.all(legs.map(async (leg, i) => {
      const mint = checked("mint_evidence", () => inspectMintAtSlot(parsed.value[i + 2], leg, clock));
      const account = checked("balance_accounts", () => readOrderTokenAccount(parsed.value[i]));
      const raw = binary.value[i];
      if (raw !== null || account !== null) {
        if (!raw || !account || raw.executable || raw.owner !== leg.tokenProgram || raw.data[1] !== "base64" ||
            account.mint !== leg.mint || account.program !== leg.tokenProgram || account.owner !== config.wallet ||
            account.decimals !== leg.decimals || !account.initialized || account.delegated || account.unsupportedExtensions) {
          throw new CanaryReviewFailure("balance_accounts");
        }
        checked("balance_accounts", () => verifyInvestmentTokenSnapshot(raw.data[0], leg, config.wallet, String(account.atoms),
          leg.tokenProgram === tokenPrograms[1] ? [7, ...mint.accountExtensions] : []));
      }
      const reserved = await heldAtoms({ environment: config.environment, network: config.network, account: atas[i], observedAt })
        .catch(() => { throw new CanaryReviewFailure("db_balance_holds"); });
      const atoms = String(account?.atoms ?? 0);
      return { account: atas[i], atoms, availableAtoms: checked("db_balance_holds", () => availableInvestmentAtoms(atoms, reserved)), mint: mint.evidence };
    }));
    const expiresAt = Math.min(observedAt + 30_000, identity.expiresAt * 1000, ...balances.map(leg => leg.mint.validUntil));
    if (now() < observedAt || now() >= expiresAt) throw new CanaryReviewFailure("balance_stale");
    return { environment: config.environment, network: config.network, userId: identity.userId, sessionId: identity.sessionId,
      wallet: config.wallet, observedAt, expiresAt, slot: String(parsed.context.slot), usdc: balances[0], xstock: balances[1],
      eligibleForExecution: false as const };
  }
  async function prepareOrder(token: string, selectedWallet: string, direction: "buy" | "sell", inputAtoms: string, requestSignal?: AbortSignal) {
    if (!config.capabilities.orders) throw new CanaryReviewFailure("orders_disabled");
    if (direction !== "buy" && direction !== "sell") throw new CanaryReviewFailure("invalid_order_input");
    const amount = checked("invalid_order_input", () => u64(inputAtoms));
    if (!amount) throw new CanaryReviewFailure("invalid_order_input");
    const evidence = await balance(token, selectedWallet, requestSignal);
    const [input, output] = direction === "buy" ? [usdc, asset] : [asset, usdc];
    const spend = direction === "buy" ? evidence.usdc : evidence.xstock;
    if (direction === "buy" && amount > u64(canaryPolicy.maximumBuyAtoms)) {
      throw policyFailure("policy_buy_amount", amount, u64(canaryPolicy.maximumBuyAtoms));
    }
    if (amount > u64(spend.availableAtoms)) throw new CanaryReviewFailure("insufficient_balance");
    const request = { inputMint: input.mint, outputMint: output.mint, inputAtoms };
    const requestedAt = now();
    const response = await orderGet(request, true, "jupiterz", { diagnostic: true,
      budget: { remaining: 2, deadline: evidence.expiresAt, signal: requestSignal } })
      .catch(() => { throw new CanaryReviewFailure("jupiter_provider_failure"); });
    if (response.kind !== "response") {
      const codes = {
        "missing-credentials": "jupiter_missing_credentials", timeout: "jupiter_timeout",
        "rate-limited": "jupiter_rate_limited", "provider-failure": "jupiter_provider_failure",
        "malformed-response": "jupiter_malformed_response",
      } as const;
      throw new CanaryReviewFailure(codes[response.kind], { metadata: { httpStatus: "status" in response ? response.status : undefined } },
        "retryAt" in response ? response.retryAt : undefined);
    }
    const raw = response.body as Record<string, unknown> | null;
    const metadata: NonNullable<CanaryReviewDiagnostic["metadata"]> = { httpStatus: response.status,
      providerErrorCode: numeric(raw?.errorCode) };
    if (response.status !== 200) throw new CanaryReviewFailure("jupiter_http_rejection", { metadata });
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new CanaryReviewFailure("jupiter_malformed_response", { metadata });
    if (raw.errorCode != null || raw.error != null || raw.errorMessage != null) {
      throw new CanaryReviewFailure("jupiter_order_unavailable", { reason: routerReason(raw.router), metadata });
    }
    if (raw.router !== "jupiterz") throw new CanaryReviewFailure("jupiter_router_mismatch", { reason: routerReason(raw.router), metadata });
    if (raw.transaction == null || raw.transaction === "") throw new CanaryReviewFailure("jupiter_missing_transaction", { metadata });
    if (typeof raw.transaction !== "string") {
      throw new CanaryReviewFailure("inspection_failed", { phase: "wire-decoding", reason: "invalid-order-transaction", metadata });
    }
    const providerRequestId = checked("jupiter_invalid_request_id", () => jupiterRequestId(raw.requestId));
    const inspection = await inspectJupiterDiagnosticOrder({ rpc, simulationRpc: rpc, raw, request,
      taker: config.wallet, input, output, observedAt: requestedAt, now, requestSignal });
    Object.assign(metadata, {
      transactionVersion: numeric(raw.transactionVersion),
      gasless: typeof raw.gasless === "boolean" ? Number(raw.gasless) : undefined,
      takerFeePayer: payerIsTaker(raw.signatureFeePayer, config.wallet),
      takerRentPayer: payerIsTaker(raw.rentFeePayer, config.wallet),
      takerPriorityPayer: payerIsTaker(raw.prioritizationFeePayer, config.wallet),
      makerFeePayer: typeof raw.maker === "string" && "feePayer" in inspection ? Number(inspection.feePayer === raw.maker) : undefined,
      signatureFeeLamports: numeric(raw.signatureFeeLamports), priorityFeeLamports: numeric(raw.prioritizationFeeLamports),
      reportedRentLamports: numeric(raw.rentFeeLamports), slippageBps: numeric(raw.slippageBps), tradingFeeBps: numeric(raw.feeBps),
      ...("signatureSlots" in inspection ? {
        signerCount: inspection.signatureSlots.length, lookupTableCount: inspection.lookupTableCount,
        takerSignerIndex: inspection.signatureSlots.findIndex(slot => slot.signer === config.wallet),
      } : {}),
    });
    if ("phase" in inspection) {
      throw new CanaryReviewFailure("inspection_failed", { phase: inspection.phase, reason: inspection.reason, metadata });
    }
    if (!("providerExpiresAt" in inspection) || !inspection.providerExpiresAt) {
      throw new CanaryReviewFailure("provider_expiry_missing", { phase: "blockhash-and-order-lifetime", metadata });
    }
    const { simulation } = inspection;
    if (simulation?.status === "not-attempted") {
      throw new CanaryReviewFailure("simulation_profile", {
        phase: "simulation-profile", reason: simulation.reason, profileReason: simulation.profileReason ?? undefined, metadata,
      });
    }
    if (simulation?.status === "simulation-error" && "error" in simulation) {
      const error = simulation.error;
      const reason = typeof error === "string" ? error : "cause" in error ? error.cause : "instruction-error";
      throw new CanaryReviewFailure("simulation_rpc_error", { phase: simulation.phase, reason, metadata: {
        ...metadata, insufficientLamports: Number(simulation.insufficientLamports),
        instructionIndex: typeof error === "object" ? Number(error.instructionIndex) : undefined,
        programErrorCode: typeof error === "object" && "customCode" in error ? Number(error.customCode) : undefined,
      } });
    }
    if (simulation?.status !== "verified" || !("effects" in simulation) || inspection.lookupTableCount !== 0) {
      throw new CanaryReviewFailure("simulation_evidence", {
        phase: simulation && "phase" in simulation ? simulation.phase : "simulation",
        reason: simulation && "reason" in simulation ? simulation.reason : undefined, metadata });
    }
    const expiresAt = Math.min(evidence.expiresAt, inspection.providerExpiresAt, inspection.mintEvidenceValidUntil, requestedAt + 30_000);
    if (now() >= expiresAt) throw new CanaryReviewFailure("order_expired", { metadata });
    const outputAtoms = String(u64(raw.outAmount));
    const minimumOutputAtoms = String(u64(raw.otherAmountThreshold));
    const mint = evidence.xstock.mint;
    const checkedAt = now();
    const scale = checked("mint_evidence", () => mintQuantityRatio("1", mint, checkedAt));
    if (!inspection.mints.some(row => row.mint === mint.mint && row.multiplier === mint.multiplier)) {
      throw new CanaryReviewFailure("mint_scale_changed");
    }
    const shares = checked("mint_evidence", () => mintQuantityRatio(direction === "buy" ? outputAtoms : inputAtoms, mint, checkedAt));
    const cash = u64(direction === "buy" ? inputAtoms : outputAtoms);
    const terms = { network: config.network, assetMint: mint.mint, assetDecimals: mint.decimals, direction, inputAtoms,
      expectedOutputAtoms: outputAtoms, minimumOutputAtoms,
      quantityScale: { numerator: String(scale.numerator), denominator: String(scale.denominator) },
      effectivePrice: { numerator: String(cash * shares.denominator),
        denominator: String(shares.numerator * BigInt(10) ** BigInt(usdc.decimals)) },
      costs: { tradingRateBps: integer(raw.feeBps, 0, 10_000), userPayableAdditionalLamports: "0" },
    };
    if (typeof raw.priceImpact !== "number" || !Number.isFinite(raw.priceImpact)) {
      throw new CanaryReviewFailure("policy_price_impact_invalid");
    }
    const priceImpactBps = Math.ceil(Math.abs(raw.priceImpact) * 100);
    const slippageBps = integer(raw.slippageBps, 0, 10_000);
    if (priceImpactBps > canaryPolicy.maximumPriceImpactBps) {
      throw policyFailure("policy_price_impact", priceImpactBps, canaryPolicy.maximumPriceImpactBps);
    }
    if (slippageBps > canaryPolicy.maximumSlippageBps) {
      throw policyFailure("policy_slippage", slippageBps, canaryPolicy.maximumSlippageBps);
    }
    if (outputAtoms !== minimumOutputAtoms) throw new CanaryReviewFailure("policy_minimum_output");
    if (terms.costs.tradingRateBps > canaryPolicy.maximumTradingRateBps) {
      throw policyFailure("policy_trading_fee", terms.costs.tradingRateBps, canaryPolicy.maximumTradingRateBps);
    }
    const fee = u64(simulation.effects.feeLamports);
    if (fee > BigInt(canaryPolicy.maximumSponsorNetworkLamports)) {
      throw policyFailure("policy_network_fee", fee, canaryPolicy.maximumSponsorNetworkLamports);
    }
    const rent = u64(simulation.effects.ata.rentLamports);
    if (rent > BigInt(canaryPolicy.maximumRentLamports)) {
      throw policyFailure("policy_rent", rent, canaryPolicy.maximumRentLamports);
    }
    const remainingVolume = u64(canaryPolicy.maximumSettledVolumeUsdcAtoms) - u64(canaryPolicy.campaignCapitalAtoms);
    if (direction === "sell" && u64(outputAtoms) > remainingVolume) {
      throw policyFailure("policy_sell_volume", u64(outputAtoms), remainingVolume);
    }
    // Server-only diagnostic handoff. HTTP quote responses never call this reader.
    return { evidence, expiresAt, direction, assetId: asset.assetId, inputAtoms, outputAtoms, minimumOutputAtoms,
      display: checked("order_presentation", () => validatedInvestmentDisplay({ terms, expiresAt }, mint, checkedAt)),
      orderCosts: jupiterNetworkCosts(raw), slippageBps, priceImpactPercent: raw.priceImpact,
      terms, spendAccount: spend.account, providerRequestId, transaction: raw.transaction, inspection: { ...inspection, simulation },
      profile: liveCanaryProfile, policy: canaryPolicy.version, eligibleForExecution: false as const };
  }
  async function planInvestment(token: string, selectedWallet: string, direction: "buy" | "sell",
    inputAtoms: string, alternativeInputAtoms?: string, requestSignal?: AbortSignal, slippage?: SlippageSetting) {
    if (!config.capabilities.orders) throw new CanaryReviewFailure("orders_disabled");
    if (direction !== "buy" && direction !== "sell") throw new CanaryReviewFailure("invalid_order_input");
    checked("invalid_order_input", () => {
      u64(inputAtoms);
      if (alternativeInputAtoms !== undefined) u64(alternativeInputAtoms);
    });
    return planManagedInvestment({ balance: await balance(token, selectedWallet, requestSignal), direction, inputAtoms, alternativeInputAtoms,
      asset, rpc, orderGet, now, policy: previewPlanningPolicy, requestSignal, nativeValuations, slippage, canaryLimits: false });
  }

  async function planTicket(token: string, selectedWallet: string, direction: "buy" | "sell", inputAtoms: string,
    requestSignal?: AbortSignal, slippage?: SlippageSetting) {
    if (!config.capabilities.orders) throw new CanaryReviewFailure("orders_disabled");
    const evidence = await balance(token, selectedWallet, requestSignal);
    const plan = await planManagedInvestment({ balance: evidence, direction, inputAtoms,
      asset, rpc, orderGet, now, policy: config.executionPolicy ?? previewPlanningPolicy,
      directOnly: config.executionPolicy?.allowFunding === false, searchSponsored: true, ticket: true, requestSignal, nativeValuations, slippage,
      managedSale: direction === "sell" && config.executionPolicy?.version === d4aInvestmentPolicy.version });
    if (plan.kind === "unavailable") {
      const retryAfterMs = plan.retryAt === undefined ? undefined : Math.max(100, plan.retryAt - now());
      return { reason: plan.reason, retryAfterMs, failure: plan.failure,
        diagnostic: primaryCanaryDiagnostic(plan.attempts), attempts: sanitizedAttempts(plan.attempts) };
    }
    if (plan.kind !== "funding-required" && plan.investment.inputAtoms !== inputAtoms) {
      return { reason: "no-supported-route" };
    }
    const presentedAt = now();
    if (presentedAt >= plan.expiresAt) return { reason: "stale-evidence", retryAfterMs: 250 };
    return { terms: presentInvestment(plan, evidence.xstock.mint, presentedAt), presentedAt };
  }

  async function prepareExecutionOrder(token: string, selectedWallet: string, direction: "buy" | "sell", inputAtoms: string,
    policy: InvestmentExecutionPolicy, continuation?: Omit<Extract<InvestmentLeg, { kind: "investment" }>, "kind">,
    requestSignal?: AbortSignal, slippage?: SlippageSetting) {
    if (!config.capabilities.orders || !policy.approved) throw new Error("investment-execution-unavailable");
    const requestedAtoms = checked("invalid_order_input", () => u64(inputAtoms));
    if (!requestedAtoms) throw new CanaryReviewFailure("invalid_order_input");
    if (direction === "buy" && policy.exactBuyAtoms !== undefined && requestedAtoms !== u64(policy.exactBuyAtoms)) {
      throw policyFailure("policy_buy_amount", requestedAtoms, u64(policy.exactBuyAtoms));
    }
    if (direction === "buy" && requestedAtoms > u64(policy.maximumBuyAtoms)) {
      throw policyFailure("policy_buy_amount", requestedAtoms, u64(policy.maximumBuyAtoms));
    }
    const observed = await balance(token, selectedWallet, requestSignal);
    if (continuation && u64(observed.slot) < u64(continuation.fundingEvidence.slot)) {
      throw new Error("stale-funding-balance-evidence");
    }
    // A continuation spends its own held budget. The journal atomically verifies ownership
    // and the reservation before approving the reviewed message.
    const evidence = continuation ? { ...observed, usdc: { ...observed.usdc, availableAtoms: observed.usdc.atoms } } : observed;
    let verified: VerifiedInvestmentOrder | undefined;
    let fundingValuation: ExactUsdc | undefined;
    const plan = await planManagedInvestment({ balance: evidence, direction, inputAtoms, asset, rpc, orderGet, now,
      policy, requestSignal, slippage, searchSponsored: continuation === undefined, directOnly: continuation !== undefined || !policy.allowFunding,
      managedSale: direction === "sell" && policy.version === d4aInvestmentPolicy.version,
      selected: (value, valuation) => { verified = value; fundingValuation = valuation; } });
    if (plan.kind === "unavailable") {
      const attempts = sanitizedAttempts(plan.attempts);
      if (plan.reason === "insufficient-balance") throw new CanaryReviewFailure("insufficient_balance", undefined, undefined, attempts);
      if (plan.reason === "invalid-budget") throw new CanaryReviewFailure("invalid_order_input", undefined, undefined, attempts);
      if (plan.reason === "sell-requires-existing-funds") throw new CanaryReviewFailure("sale_native_funds_required", undefined, undefined, attempts);
      if (plan.reason === "rate-limited") {
        // A rate-limited fallback never replaces an earlier managed-cap
        // refusal. Keep the cap as the primary, actionable diagnostic while the
        // rate-limit outcome stays independently visible in the attempt history
        // and its retry hint.
        const primary = primaryCanaryDiagnostic(plan.attempts);
        const rate = [...plan.attempts].reverse().find(attempt => attempt.diagnostic?.code === "jupiter_rate_limited")?.diagnostic;
        const diagnostic = primary?.code === "policy_sale_output_quoted" ? primary : rate;
        throw new CanaryReviewFailure(diagnostic?.code ?? "jupiter_rate_limited", diagnostic, plan.retryAt, attempts);
      }
      const diagnostic = primaryCanaryDiagnostic(plan.attempts);
      throw new CanaryReviewFailure(diagnostic?.code ?? "simulation_evidence", diagnostic, plan.retryAt, attempts);
    }
    if (!verified) throw new CanaryReviewFailure("simulation_evidence");
    const { candidate, settlement, raw } = verified;
    const isFunding = plan.kind === "funding-required";
    if (isFunding && (u64(plan.investment.costs.netNativeConsumptionLamports) > u64(policy.maximumUserNativeLamports) ||
        u64(plan.investment.costs.netNativeConsumptionLamports) > u64(policy.maximumCampaignUserNativeLamports))) {
      throw new Error("investment-execution-policy");
    }
    const leg: InvestmentLeg = continuation ? { kind: "investment", ...continuation } :
      { kind: isFunding ? "funding" : "direct", totalBudgetAtoms: plan.totalUsdcBudgetAtoms };
    const authorization: ExecutionAuthorization = policy.version === d4aInvestmentPolicy.version ? {
      slippage: d4aAuthorization.version,
      ...(direction === "sell" && candidate.profile === "managed-swap-v0"
        ? { managedSale: d4aManagedSaleAuthorization.version } : {}),
    } : {};
    checkExecutionOrder(policy, verified, leg, slippageCeilingBps(slippage, policy.maximumSlippageBps), authorization);
    if (direction === "buy" && !isFunding && candidate.inputAtoms !== inputAtoms) {
      throw new Error("investment-budget-changed");
    }
    const mint = evidence.xstock.mint;
    const { quantityScale, expectedUsdcAtomsPerShare } = plan.terms;
    const { minimumOutputAtoms, expectedOutputAtoms: outputAtoms } = candidate;
    const terms = { network: config.network, direction, assetMint: mint.mint, assetDecimals: mint.decimals,
      inputAtoms: candidate.inputAtoms, expectedOutputAtoms: outputAtoms, minimumOutputAtoms, quantityScale,
      effectivePrice: { numerator: expectedUsdcAtomsPerShare.numerator,
        denominator: String(BigInt(expectedUsdcAtomsPerShare.denominator) * BigInt(1_000_000)) },
      costs: { tradingRateBps: candidate.costs.tradingFee.rateBps, userPayableAdditionalLamports: candidate.costs.netNativeConsumptionLamports },
    };
    const presentation = presentInvestment(plan, mint, now());
    const parent = plan.kind === "funding-required" && policy.allowBoundedContinuation ? {
      deadline: config.authorizationUntil, assetMint: mint.mint, quantityScale,
      budgetAtoms: plan.totalUsdcBudgetAtoms, fundingDebitAtoms: candidate.inputAtoms,
      fundingMinimumCreditAtoms: candidate.minimumOutputAtoms, maximumFundingAtoms: candidate.inputAtoms,
      remainingAtoms: plan.investment.inputAtoms, minimumSharesAtoms: plan.investment.minimumOutputAtoms,
      maximumNativeAtoms: plan.investment.costs.netNativeConsumptionLamports,
      maximumUpfrontAtoms: plan.investment.costs.upfrontLamports,
      maximumSetupAtoms: plan.investment.costs.setup.lamports, setupPayer: plan.investment.costs.setup.payer,
      maximumTradingRateBps: plan.investment.costs.tradingFee.rateBps,
      maximumSlippageBps: slippageCeilingBps(slippage, policy.maximumSlippageBps), maximumPriceImpactBps: policy.maximumPriceImpactBps,
    } : undefined;
    const expiresAt = Math.min(candidate.expiresAt, plan.expiresAt, config.authorizationUntil);
    if (!Number.isFinite(expiresAt) || now() >= expiresAt) throw new CanaryReviewFailure("order_expired");
    const usdcDisplay = (value: typeof plan.terms.accountSetupUsdcAtoms) => value === null ? null :
      decimalAmount((BigInt(value.numerator) + BigInt(value.denominator) - BigInt(1)) / BigInt(value.denominator), 6);
    if (isFunding && !fundingValuation || !isFunding && candidate.costs.netNativeConsumptionLamports !== "0" &&
      plan.terms.userNativeCostUsdcAtoms === null) throw new CanaryReviewFailure("simulation_evidence");
    const fundingValue = (atoms: string) => {
      const value = usdcEquivalent(atoms, fundingValuation ?? null);
      return value === null ? "" : decimalAmount(BigInt(value.numerator) / BigInt(value.denominator), 6);
    };
    const display = isFunding ? {
      input: decimalAmount(u64(terms.inputAtoms), 6), output: fundingValue(outputAtoms),
      minimum: fundingValue(minimumOutputAtoms), orderPrice: "0", additionalFees: "0",
      tradingRate: decimalAmount(BigInt(candidate.costs.tradingFee.rateBps), 4),
      totalSettlement: decimalAmount(u64(terms.inputAtoms), 6), expiresAt,
    } : validatedInvestmentDisplay({ terms, expiresAt }, mint, now());
    return { evidence, expiresAt, direction, assetId: asset.assetId, inputAtoms: candidate.inputAtoms, outputAtoms, minimumOutputAtoms,
      display, terms, spendAccount: (direction === "buy" ? evidence.usdc : evidence.xstock).account,
      providerRequestId: jupiterRequestId(raw.requestId), transaction: String(raw.transaction), profile: candidate.profile,
      policy: policy.version, slippageBps: candidate.returnedSlippageBps, priceImpactPercent: Number(raw.priceImpact),
      orderCosts: candidate.costs, eligibleForExecution: false as const,
      execution: { leg, verified, parent, presentation, policyCommitment: digest(policy), requestInputAtoms: inputAtoms,
        authorization: authorization.slippage, managedSaleAuthorization: authorization.managedSale,
        display: { kind: leg.kind, budget: decimalAmount(u64(leg.totalBudgetAtoms), 6),
          accountSetup: isFunding || candidate.costs.setup.payer !== "taker" ? "0" : usdcDisplay(plan.terms.accountSetupUsdcAtoms),
          networkFees: isFunding ? "0" : usdcDisplay(plan.terms.additionalNetworkCostUsdcAtoms),
          retainedFunds: isFunding ? null : usdcDisplay(plan.terms.residualNetworkReserveUsdcAtoms) } },
      inspection: { messageCommitment: candidate.messageCommitment, blockhashSlot: candidate.blockhashSlot,
        providerLastValidBlockHeight: candidate.providerLastValidBlockHeight, settlement },
      // Presentation-only history of the routes this review actually tried;
      // it is returned in the HTTP response and never persisted or authorized.
      attempts: sanitizedAttempts(plan.attempts),
    };
  }

  async function revalidateExecutionOrder(verified: VerifiedInvestmentOrder, evidence: Awaited<ReturnType<typeof balance>>,
    loadedAddresses: ResolvedTransaction["loadedAddresses"]): Promise<{
      managed: boolean; simulation: RefreshedSimulation }> {
    const { candidate, raw, settlement } = verified;
    const direction = candidate.inputMint === usdc.mint ? "buy" : "sell";
    const [input, output] = candidate.nativeOutput ? [usdc, { mint: SOL_FEE_MINT, tokenProgram: usdc.tokenProgram, decimals: 9 }] :
      direction === "buy" ? [usdc, asset] : [asset, usdc];
    const inspected = await inspectJupiterDiagnosticOrder({ rpc, simulationRpc: rpc, managedRpc: rpc, raw,
      request: { inputMint: input.mint, outputMint: output.mint, inputAtoms: candidate.inputAtoms },
      taker: evidence.wallet, input, output, observedAt: candidate.observedAt, now, planning: true });
    const simulation = ("managedSimulation" in inspected ? inspected.managedSimulation : undefined) ??
      ("simulation" in inspected ? inspected.simulation : undefined);
    const spend = direction === "buy" ? evidence.usdc : evidence.xstock;
    if (!("messageCommitment" in inspected) || inspected.messageCommitment !== candidate.messageCommitment ||
        simulation?.status !== "verified" || !("effects" in simulation) ||
        simulation.effects.inputAtomsBefore !== spend.atoms || u64(simulation.slot) < u64(evidence.slot) ||
        (!candidate.nativeOutput && !("mints" in inspected && inspected.mints.some(mint => mint.mint === evidence.xstock.mint.mint &&
          mint.multiplier === evidence.xstock.mint.multiplier)))) throw new Error("changed-execution-evidence");
    const effects = simulation.effects;
    if (!("inputDebitAtoms" in effects) || typeof effects.inputDebitAtoms !== "string" ||
        !("outputCreditAtoms" in effects) || typeof effects.outputCreditAtoms !== "string" ||
        !effects.balanceEffectCommitment || !effects.cpiCommitment) throw new Error("changed-execution-evidence");
    const managedSettlement = settlement.managed;
    const modernManaged = managedSettlement !== undefined && managedSettlement.terms.fee !== undefined;
    if (managedSettlement === undefined || !modernManaged) {
      // Fixed-output profiles, and genuine historical managed operations that
      // predate fee authorization, keep the exact effect and CPI contract.
      if (effects.balanceEffectCommitment !== settlement.balanceEffectCommitment ||
          effects.cpiCommitment !== settlement.cpiCommitment) throw new Error("changed-execution-evidence");
    } else {
      if (!("loadedAddresses" in inspected) || digest(inspected.loadedAddresses) !== digest(loadedAddresses) ||
          !("managed" in effects) || !effects.managed || canonicalDigest(effects.managed) !== canonicalDigest(managedSettlement)) {
        throw new Error("changed-execution-evidence");
      }
      const fee = managedSettlement.terms.fee!;
      const effective = managedSettlement.terms.effectiveMinimumOutputAtoms ??
        (u64(managedSettlement.plan.minimumOutputAtoms ?? "0") > u64(managedSettlement.terms.minimumOutputAtoms) ?
          managedSettlement.plan.minimumOutputAtoms! : managedSettlement.terms.minimumOutputAtoms);
      if (effects.inputDebitAtoms !== managedSettlement.terms.inputAtoms ||
          u64(effects.outputCreditAtoms) < u64(effective) ||
          !("feeDestination" in effects) || effects.feeDestination !== fee.destination ||
          !("grossOutputAtoms" in effects) || !("platformFeeAtoms" in effects) ||
          u64(effects.grossOutputAtoms as string) !== u64(effects.outputCreditAtoms) + u64(effects.platformFeeAtoms as string) ||
          u64(effects.platformFeeAtoms as string) > u64(effects.grossOutputAtoms as string) * BigInt(fee.platformRateBps) / BigInt(10_000)) {
        throw new Error("changed-execution-evidence");
      }
    }
    // Reconcile the observed costs with the reviewed settlement before they are
    // sealed: the fee must equal the reviewed fee, and a taker-paid setup must
    // equal the observed rent. The caller also bounds them by policy.
    if (String(effects.feeLamports) !== String(settlement.feeLamports) ||
        (candidate.costs.setup.payer === "taker" &&
          String(effects.ata?.rentLamports ?? "0") !== candidate.costs.setup.lamports)) {
      throw new Error("changed-execution-costs");
    }
    const authorizedMinimumOutputAtoms = "authorizedMinimumOutputAtoms" in effects &&
      typeof effects.authorizedMinimumOutputAtoms === "string" ? effects.authorizedMinimumOutputAtoms : null;
    const refreshedManaged = modernManaged && managedSettlement !== undefined ? {
      inputAtoms: managedSettlement.terms.inputAtoms,
      grossOutputAtoms: "grossOutputAtoms" in effects ? String(effects.grossOutputAtoms) : "",
      platformFeeAtoms: "platformFeeAtoms" in effects ? String(effects.platformFeeAtoms) : "",
      effectiveMinimumOutputAtoms: authorizedMinimumOutputAtoms ?? managedSettlement.terms.minimumOutputAtoms,
      instructionMinimumOutputAtoms: managedSettlement.plan.minimumOutputAtoms ?? "0",
      providerMinimumOutputAtoms: managedSettlement.terms.minimumOutputAtoms,
      fee: managedSettlement.terms.fee!,
      inputAccount: managedSettlement.terms.input.ata,
      outputAccount: managedSettlement.terms.output.ata,
      taker: managedSettlement.terms.taker,
      feeDestination: "feeDestination" in effects ? (effects.feeDestination as string | null) : null,
      routeIndex: managedSettlement.plan.routeIndex,
      setupIndex: managedSettlement.plan.setupIndex,
      setupPayer: managedSettlement.plan.setupPayer,
      rentLamports: managedSettlement.rentLamports,
      size: managedSettlement.size,
      feeLamports: managedSettlement.feeLamports,
      cpiCommitment: effects.cpiCommitment,
    } : undefined;
    return { managed: settlement.managed !== undefined, simulation: {
      messageCommitment: inspected.messageCommitment,
      transactionCommitment: canonicalDigest(raw.transaction),
      balanceEffectCommitment: effects.balanceEffectCommitment,
      cpiCommitment: effects.cpiCommitment,
      inputDebitAtoms: effects.inputDebitAtoms,
      outputCreditAtoms: effects.outputCreditAtoms,
      minimumOutputAtoms: authorizedMinimumOutputAtoms ?? candidate.minimumOutputAtoms,
      slot: simulation.slot,
      observedAt: now(),
      costs: {
        feeLamports: String(effects.feeLamports ?? "0"),
        rentLamports: String(effects.ata?.rentLamports ?? "0"),
        userPayableAdditionalLamports: candidate.costs.netNativeConsumptionLamports,
        tradingRateBps: candidate.costs.tradingFee.rateBps,
      },
      ...(refreshedManaged === undefined ? {} : { managed: refreshedManaged }),
    } };
  }

  return { authorize, balance, prepareOrder, planInvestment, planTicket, prepareExecutionOrder, revalidateExecutionOrder };
}

export type CanaryOrder = Awaited<ReturnType<ReturnType<typeof createCanaryReader>["prepareOrder"]>>;

export type CanaryBalance = Awaited<ReturnType<ReturnType<typeof createCanaryReader>["balance"]>>;

export type GeneralCanaryOrder = Awaited<ReturnType<ReturnType<typeof createCanaryReader>["prepareExecutionOrder"]>>;
