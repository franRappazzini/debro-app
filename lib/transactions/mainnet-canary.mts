import { presentInvestment } from "./investment-presentation.mts";
import { address, createSolanaRpc, type Slot } from "@solana/kit";
import { createIdentityVerifier } from "../auth/identity.mts";
import { verifiedAssets, type VerifiedAsset } from "../market-data/verified-assets.mts";
import { assertRpcNetwork, walletNetworks } from "../portfolio/networks.mts";
import { createWalletKindResolver } from "../portfolio/wallets.mts";
import { tokenPrograms } from "../xstocks/catalog.mts";
import { clockAddress, readMintClock } from "../xstocks/mint-amounts.mts";
import { CanaryReviewFailure, firstMeaningfulDiagnostic, lastMeaningfulDiagnostic, readCanaryReviewDiagnostic, type CanaryReviewDiagnostic } from "./canary-review-diagnostics.mts";
import { digest, canonicalDigest } from "./reconciliation.mts";
import { integer, u64 } from "./amounts.mts";
import { inspectJupiterDiagnosticOrder, inspectMintAtSlot, readOrderTokenAccount, takerTokenAddress } from "./jupiter-order-inspection.mts";
import { createJupiterDiagnosticOrderGet } from "./jupiter-quote-transport.mts";
import { jupiterRequestId } from "./jupiter-contract.mts";
import { planInvestment as planManagedInvestment, transientRouteCodes, type VerifiedInvestmentOrder } from "./investment-plan.mts";
import { investmentTerms, checkExecutionOrder } from "./investment-execution-policy.mts";
import type { ResolvedTransaction } from "./wire.mts";
import { decimalAmount } from "../xstocks/mint-amounts.mts";
import { validatedInvestmentDisplay } from "./investment-preview.mts";
import { verifyInvestmentTokenSnapshot } from "./jupiter-simulation.mts";
import { slippageCeilingBps, type SlippageSetting } from "./slippage-settings.mts";
import type { RefreshedSimulation } from "./canary-consent.mts";

const network = walletNetworks.mainnet;
const usdc = { mint: network.usdcMint, tokenProgram: network.usdcProgram, decimals: network.usdcDecimals };
export function investmentAsset(assetId: string) {
  return verifiedAssets.find(asset => asset.assetId === assetId);
}

type AttemptLike = { router: string | null; stage: string; result: string; diagnostic?: CanaryReviewDiagnostic;
  route: readonly { label: string; bps: number | null }[]; requestedSlippageBps: number | null; returnedSlippageBps: number | null;
  budgetUsed?: number; inspectionMs?: number };

/** Route attempts projected onto the closed diagnostic vocabulary. */
function sanitizedAttempts(attempts: readonly AttemptLike[]) {
  return attempts.map(({ router, stage, result, diagnostic, route, requestedSlippageBps, returnedSlippageBps, budgetUsed, inspectionMs }) => ({
    router, stage, result, route, requestedSlippageBps, returnedSlippageBps, budgetUsed, inspectionMs, diagnostic: readCanaryReviewDiagnostic(diagnostic),
  }));
}

export function readCanaryConfiguration(env: Readonly<Record<string, string | undefined>>) {
  if (env.DEBRO_ENVIRONMENT === undefined && env.VERCEL_GIT_COMMIT_REF !== "gecko-mainnet" &&
      env.NEXT_PUBLIC_DEBRO_CANARY !== "true") return null;
  const mobile = env.VERCEL_GIT_COMMIT_REF === "codex/mobile-integration" &&
    env.VERCEL_PROJECT_PRODUCTION_URL === "debro-mobile-integration.vercel.app" &&
    env.DEBRO_MOBILE_INTEGRATION === "enabled";
  if (env.DEBRO_ENVIRONMENT !== "gecko-mainnet" || env.VERCEL_ENV !== "preview" ||
      (!mobile && env.VERCEL_GIT_COMMIT_REF !== "gecko-mainnet") || env.DEBRO_CANARY_NETWORK !== "mainnet" ||
      env.NEXT_PUBLIC_DEBRO_CANARY !== "true") throw new Error("invalid-canary-environment");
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
  const trading = env.DEBRO_MAINNET_TRADING_ENABLED;
  if (trading !== undefined && trading !== "true" && trading !== "false") throw new Error("invalid-mainnet-trading-setting");
  if (trading === "true" && env.DEBRO_CANARY_AUDIT_ACCESS !== "protected-owner-only") {
    throw new Error("private-mainnet-access-required");
  }
  const appSecret = required("DEBRO_CANARY_PRIVY_APP_SECRET");
  const jupiterApiKey = required("DEBRO_CANARY_JUPITER_API_KEY");
  const coinGeckoApiKey = required("DEBRO_CANARY_COINGECKO_API_KEY");
  if (appSecret === env.PRIVY_APP_SECRET || databaseUrl === env.DATABASE_URL ||
      jupiterApiKey === env.JUPITER_API_KEY || coinGeckoApiKey === env.COINGECKO_API_KEY) {
    throw new Error("mixed-canary-configuration");
  }
  return { environment: "gecko-mainnet", network: "mainnet", appId, appSecret, clientId,
    tradingEnabled: trading === "true", rpcUrl, databaseUrl, jupiterApiKey, coinGeckoApiKey } as const;
}

export function availableInvestmentAtoms(balance: string, reserved: string, percentage = 100) {
  const available = u64(balance) - u64(reserved);
  return String((available < BigInt(0) ? BigInt(0) : available) * BigInt(integer(percentage, 0, 100)) / BigInt(100));
}

function checked<T>(code: CanaryReviewDiagnostic["code"], read: () => T): T {
  try { return read(); } catch { throw new CanaryReviewFailure(code); }
}

// A transient final discovery keeps its own diagnostic: an earlier generic
// no-route must not be presented as the reason the review could not proceed.
function routeDiagnostic(plan: { reason: string; attempts: readonly AttemptLike[] }) {
  const last = plan.attempts.at(-1)?.diagnostic;
  const first = firstMeaningfulDiagnostic(plan.attempts);
  if (first) return first;
  return plan.reason === "provider-temporary" && last && transientRouteCodes.has(last.code)
    ? last : lastMeaningfulDiagnostic(plan.attempts);
}

type Configuration = NonNullable<ReturnType<typeof readCanaryConfiguration>>;
type CanaryRpc = Parameters<typeof planManagedInvestment>[0]["rpc"];
type Reservations = (input: { environment: "gecko-mainnet"; network: "mainnet"; account: string; observedAt: number }) => Promise<string>;

export function createCanaryReader(config: Configuration, heldAtoms: Reservations, {
  rpc = createSolanaRpc(config.rpcUrl), now = Date.now, latestFinalizedSlot = async () => null,
  verify = createIdentityVerifier({ appId: config.appId, appSecret: config.appSecret }),
  associated = createWalletKindResolver({ appId: config.appId, appSecret: config.appSecret }),
  orderGet = (wallet: string) => createJupiterDiagnosticOrderGet(wallet, { apiKey: () => config.jupiterApiKey }),
}: {
  rpc?: CanaryRpc;
  now?: () => number;
  latestFinalizedSlot?: (wallet: string) => Promise<Slot | null>;
  verify?: ReturnType<typeof createIdentityVerifier>;
  associated?: ReturnType<typeof createWalletKindResolver>;
  orderGet?: (wallet: string) => ReturnType<typeof createJupiterDiagnosticOrderGet>;
} = {}) {
  if (typeof window !== "undefined") throw new Error("canary-server-only");
  async function authorize(token: string, selectedWallet: string) {
    const observedAt = now();
    const identity = await verify(token).catch(() => null);
    if (!identity?.sessionId || !identity.userId ||
        !Number.isSafeInteger(identity.expiresAt)) throw new CanaryReviewFailure("authentication_failed");
    if (identity.expiresAt * 1000 <= observedAt) throw new CanaryReviewFailure("session_expired");
    checked("wallet_selection_mismatch", () => address(selectedWallet));
    const wallets = await associated(identity.userId).catch(() => { throw new CanaryReviewFailure("wallet_association_unavailable"); });
    const walletKind = wallets.get(selectedWallet);
    if (walletKind === undefined) throw new CanaryReviewFailure("wallet_not_associated");
    if (identity.expiresAt * 1000 <= now()) throw new CanaryReviewFailure("session_expired");
    return { ...identity, selectedWallet, walletKind };
  }
  async function balance(token: string, selectedWallet: string, asset: VerifiedAsset, requestSignal?: AbortSignal,
    authorizedIdentity?: Awaited<ReturnType<typeof authorize>>) {
    const observedAt = now();
    const identity = authorizedIdentity ?? await authorize(token, selectedWallet);
    if (identity.selectedWallet !== selectedWallet || identity.expiresAt * 1000 <= now()) throw new CanaryReviewFailure("session_expired");
    const abortSignal = requestSignal ? AbortSignal.any([requestSignal, AbortSignal.timeout(6000)]) : AbortSignal.timeout(6000);
    await assertRpcNetwork(rpc, network, abortSignal).catch(() => { throw new CanaryReviewFailure("balance_network"); });
    const minContextSlot = await latestFinalizedSlot(selectedWallet).catch(() => { throw new CanaryReviewFailure("db_balance_slot"); });
    const legs = [usdc, asset];
    const atas = await Promise.all(legs.map(leg => takerTokenAddress(selectedWallet, leg)));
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
            account.mint !== leg.mint || account.program !== leg.tokenProgram || account.owner !== selectedWallet ||
            account.decimals !== leg.decimals || !account.initialized || account.delegated || account.unsupportedExtensions) {
          throw new CanaryReviewFailure("balance_accounts");
        }
        checked("balance_accounts", () => verifyInvestmentTokenSnapshot(raw.data[0], leg, selectedWallet, String(account.atoms),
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
      wallet: selectedWallet, observedAt, expiresAt, slot: String(parsed.context.slot), usdc: balances[0], xstock: balances[1],
      eligibleForExecution: false as const };
  }
  async function planTicket(token: string, selectedWallet: string, asset: VerifiedAsset, direction: "buy" | "sell", inputAtoms: string,
    requestSignal?: AbortSignal, slippage?: SlippageSetting, identity?: Awaited<ReturnType<typeof authorize>>) {
    const evidence = await balance(token, selectedWallet, asset, requestSignal, identity);
    const { mint, tokenProgram, decimals } = asset;
    const plan = await planManagedInvestment({ balance: evidence, direction, inputAtoms,
      asset: { mint, tokenProgram, decimals }, rpc, orderGet: orderGet(selectedWallet), now, policy: investmentTerms,
      ticket: true, requestSignal, slippage });
    if (plan.kind === "unavailable") {
      const retryAfterMs = plan.retryAt === undefined ? undefined : Math.max(100, plan.retryAt - now());
      return { reason: plan.reason, retryAfterMs, failure: plan.failure,
        diagnostic: routeDiagnostic(plan), attempts: sanitizedAttempts(plan.attempts) };
    }
    if (plan.investment.inputAtoms !== inputAtoms) {
      return { reason: "no-supported-route" };
    }
    const presentedAt = now();
    if (presentedAt >= plan.expiresAt) return { reason: "stale-evidence", retryAfterMs: 250 };
    return { terms: presentInvestment(plan, evidence.xstock.mint, presentedAt), presentedAt };
  }

  async function prepareExecutionOrder(token: string, selectedWallet: string, asset: VerifiedAsset,
    direction: "buy" | "sell", inputAtoms: string, requestSignal?: AbortSignal, slippage?: SlippageSetting,
    identity?: Awaited<ReturnType<typeof authorize>>) {
    if (!config.tradingEnabled) throw new CanaryReviewFailure("orders_disabled");
    const evidence = await balance(token, selectedWallet, asset, requestSignal, identity);
    let verified: VerifiedInvestmentOrder | undefined;
    const { mint: assetMint, tokenProgram, decimals } = asset;
    const plan = await planManagedInvestment({ balance: evidence, direction, inputAtoms, asset: { mint: assetMint, tokenProgram, decimals }, rpc,
      orderGet: orderGet(selectedWallet), now, policy: investmentTerms, requestSignal, slippage,
      selected: value => { verified = value; } });
    if (plan.kind === "unavailable") {
      const attempts = sanitizedAttempts(plan.attempts);
      if (plan.reason === "insufficient-balance") throw new CanaryReviewFailure("insufficient_balance", undefined, undefined, attempts);
      if (plan.reason === "invalid-budget") throw new CanaryReviewFailure("invalid_order_input", undefined, undefined, attempts);
      if (plan.reason === "native-funds-required") throw new CanaryReviewFailure("native_funds_required", undefined, undefined, attempts);
      if (plan.reason === "rate-limited") {
        const meaningful = firstMeaningfulDiagnostic(plan.attempts) ?? lastMeaningfulDiagnostic(plan.attempts);
        const diagnostic = meaningful && meaningful.code !== "jupiter_no_route" ? meaningful :
          plan.attempts.findLast(attempt => attempt.diagnostic)?.diagnostic;
        throw new CanaryReviewFailure(diagnostic?.code ?? "jupiter_rate_limited", diagnostic, plan.retryAt, attempts);
      }
      const diagnostic = routeDiagnostic(plan);
      throw new CanaryReviewFailure(diagnostic?.code ?? "simulation_evidence", diagnostic, plan.retryAt, attempts);
    }
    if (!verified) throw new CanaryReviewFailure("simulation_evidence");
    const { candidate, settlement, raw } = verified;
    const leg = { kind: "direct" as const, totalBudgetAtoms: plan.totalUsdcBudgetAtoms };
    checkExecutionOrder(verified, slippageCeilingBps(slippage));
    if (candidate.inputAtoms !== inputAtoms) throw new Error("investment-input-changed");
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
    const expiresAt = Math.min(candidate.expiresAt, plan.expiresAt);
    if (!Number.isFinite(expiresAt) || now() >= expiresAt) throw new CanaryReviewFailure("order_expired");
    const usdcDisplay = (value: typeof plan.terms.accountSetupUsdcAtoms) => value === null ? null :
      decimalAmount((BigInt(value.numerator) + BigInt(value.denominator) - BigInt(1)) / BigInt(value.denominator), 6);
    const display = validatedInvestmentDisplay({ terms, expiresAt }, mint, now());
    return { evidence, expiresAt, direction, assetId: asset.assetId, inputAtoms: candidate.inputAtoms, outputAtoms, minimumOutputAtoms,
      display, terms, spendAccount: (direction === "buy" ? evidence.usdc : evidence.xstock).account,
      providerRequestId: jupiterRequestId(raw.requestId), transaction: String(raw.transaction), profile: candidate.profile,
      policy: investmentTerms.version, slippageBps: candidate.returnedSlippageBps, priceImpactPercent: Number(raw.priceImpact),
      orderCosts: candidate.costs, eligibleForExecution: false as const,
      execution: { leg, verified, presentation, policyCommitment: digest(investmentTerms), requestInputAtoms: inputAtoms,
        display: { kind: leg.kind, budget: decimalAmount(u64(leg.totalBudgetAtoms), 6),
          accountSetup: candidate.costs.setup.payer !== "taker" ? "0" : usdcDisplay(plan.terms.accountSetupUsdcAtoms),
          networkFees: usdcDisplay(plan.terms.additionalNetworkCostUsdcAtoms),
          retainedFunds: usdcDisplay(plan.terms.residualNetworkReserveUsdcAtoms) } },
      inspection: { messageCommitment: candidate.messageCommitment, blockhashSlot: candidate.blockhashSlot,
        providerExpiresAt: candidate.providerExpiresAt ?? null,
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
    const { mint, tokenProgram, decimals } = evidence.xstock.mint;
    const asset = { mint, tokenProgram, decimals };
    const [input, output] = direction === "buy" ? [usdc, asset] : [asset, usdc];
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
    // Bind observed network fees and setup rent to the reviewed costs.
    if (String(effects.feeLamports) !== String(settlement.feeLamports) ||
        String(effects.ata?.rentLamports ?? "0") !== candidate.costs.setup.lamports) {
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

  return { authorize, balance, planTicket, prepareExecutionOrder, revalidateExecutionOrder };
}

export type CanaryBalance = Awaited<ReturnType<ReturnType<typeof createCanaryReader>["balance"]>>;

export type GeneralCanaryOrder = Awaited<ReturnType<ReturnType<typeof createCanaryReader>["prepareExecutionOrder"]>>;
