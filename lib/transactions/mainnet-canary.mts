import { address, createSolanaRpc, type Slot } from "@solana/kit";
import { createIdentityVerifier } from "../auth/identity.mts";
import { verifiedAssets } from "../market-data/verified-assets.mts";
import { assertRpcNetwork, walletNetworks } from "../portfolio/networks.mts";
import { createWalletResolver } from "../portfolio/wallets.mts";
import { tokenPrograms } from "../xstocks/catalog.mts";
import { clockAddress, mintQuantityRatio, readMintClock } from "../xstocks/mint-amounts.mts";
import { integer, u64 } from "./amounts.mts";
import { inspectJupiterDiagnosticOrder, inspectMintAtSlot, readOrderTokenAccount, takerTokenAddress } from "./jupiter-order-inspection.mts";
import { createJupiterDiagnosticOrderGet } from "./jupiter-quote-transport.mts";
import { jupiterNetworkCosts, jupiterRequestId } from "./jupiter-contract.mts";
import { validatedInvestmentDisplay } from "./investment-preview.mts";
import { verifyInvestmentTokenSnapshot } from "./jupiter-simulation.mts";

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
  if (capabilities.deposits || capabilities.withdrawals || (financial &&
      (!canaryPolicy.approved || env.DEBRO_CANARY_READ_ONLY !== "false" ||
        env.DEBRO_CANARY_POLICY_VERSION !== canaryPolicy.version || !capabilities.balances ||
        !Number.isFinite(authorizationFrom) || !Number.isFinite(authorizationUntil) ||
        authorizationUntil <= authorizationFrom || authorizationUntil - authorizationFrom > canaryPolicy.maximumAuthorizationMs))) {
    throw new Error("canary-financial-capability-unapproved");
  }
  if (!canaryPolicy.approved && env.DEBRO_CANARY_READ_ONLY !== "true") throw new Error("canary-read-only-required");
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
    rpcUrl, databaseUrl, jupiterApiKey, coinGeckoApiKey } as const;
}

export function availableInvestmentAtoms(balance: string, reserved: string, percentage = 100) {
  const available = u64(balance) - u64(reserved);
  return String((available < BigInt(0) ? BigInt(0) : available) * BigInt(integer(percentage, 0, 100)) / BigInt(100));
}

type Configuration = NonNullable<ReturnType<typeof readCanaryConfiguration>>;
type CanaryRpc = Parameters<typeof inspectJupiterDiagnosticOrder>[0]["rpc"] & NonNullable<Parameters<typeof inspectJupiterDiagnosticOrder>[0]["simulationRpc"]>;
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
  async function authorize(token: string, selectedWallet: string) {
    const observedAt = now();
    const identity = await verify(token);
    if (!identity?.sessionId || identity.userId !== config.ownerId || selectedWallet !== config.wallet ||
        !Number.isSafeInteger(identity.expiresAt) || identity.expiresAt * 1000 <= observedAt || !(await associated(identity.userId)).includes(config.wallet)) {
      throw new Error("canary-wallet-unavailable");
    }
    if (identity.expiresAt * 1000 <= now()) throw new Error("expired-canary-session");
    return identity;
  }
  async function balance(token: string, selectedWallet: string) {
    if (!config.capabilities.balances) throw new Error("canary-balances-disabled");
    const observedAt = now();
    const identity = await authorize(token, selectedWallet);
    const abortSignal = AbortSignal.timeout(6000);
    await assertRpcNetwork(rpc, network, abortSignal);
    const minContextSlot = await latestFinalizedSlot(config.wallet);
    const legs = [usdc, asset];
    const atas = await Promise.all(legs.map(leg => takerTokenAddress(config.wallet, leg)));
    const parsed = await rpc.getMultipleAccounts([...atas, ...legs.map(leg => address(leg.mint)), address(clockAddress)],
      { encoding: "jsonParsed", commitment: "finalized", minContextSlot: minContextSlot ?? undefined }).send({ abortSignal });
    if (parsed.value.length !== 5 || (minContextSlot !== null && parsed.context.slot < minContextSlot)) throw new Error("incomplete-canary-balance");
    const clock = readMintClock(parsed.value[4], parsed.context.slot, now());
    const binary = await rpc.getMultipleAccounts(atas, { encoding: "base64", commitment: "finalized", minContextSlot: parsed.context.slot }).send({ abortSignal });
    if (binary.value.length !== 2 || binary.context.slot < parsed.context.slot) throw new Error("incomplete-canary-balance");
    const balances = await Promise.all(legs.map(async (leg, i) => {
      const mint = inspectMintAtSlot(parsed.value[i + 2], leg, clock);
      const account = readOrderTokenAccount(parsed.value[i]);
      const raw = binary.value[i];
      if (raw !== null || account !== null) {
        if (!raw || !account || raw.executable || raw.owner !== leg.tokenProgram || raw.data[1] !== "base64" ||
            account.mint !== leg.mint || account.program !== leg.tokenProgram || account.owner !== config.wallet ||
            account.decimals !== leg.decimals || !account.initialized || account.delegated || account.unsupportedExtensions) {
          throw new Error("invalid-canary-spend-account");
        }
        verifyInvestmentTokenSnapshot(raw.data[0], leg, config.wallet, String(account.atoms),
          leg.tokenProgram === tokenPrograms[1] ? [7, ...mint.accountExtensions] : []);
      }
      const reserved = await heldAtoms({ environment: config.environment, network: config.network, account: atas[i], observedAt });
      const atoms = String(account?.atoms ?? 0);
      return { account: atas[i], atoms, availableAtoms: availableInvestmentAtoms(atoms, reserved), mint: mint.evidence };
    }));
    const expiresAt = Math.min(observedAt + 30_000, identity.expiresAt * 1000, ...balances.map(leg => leg.mint.validUntil));
    if (now() < observedAt || now() >= expiresAt) throw new Error("stale-canary-balance");
    return { environment: config.environment, network: config.network, userId: identity.userId, sessionId: identity.sessionId,
      wallet: config.wallet, observedAt, expiresAt, slot: String(parsed.context.slot), usdc: balances[0], xstock: balances[1],
      eligibleForExecution: false as const };
  }
  async function prepareOrder(token: string, selectedWallet: string, direction: "buy" | "sell", inputAtoms: string) {
    if (!config.capabilities.orders) throw new Error("canary-orders-disabled");
    if (direction !== "buy" && direction !== "sell") throw new Error("unsupported-canary-direction");
    const evidence = await balance(token, selectedWallet);
    const [input, output] = direction === "buy" ? [usdc, asset] : [asset, usdc];
    const spend = direction === "buy" ? evidence.usdc : evidence.xstock;
    if (!u64(inputAtoms) || u64(inputAtoms) > u64(spend.availableAtoms) ||
        (direction === "buy" && u64(inputAtoms) > u64(canaryPolicy.maximumBuyAtoms))) throw new Error("insufficient-canary-balance");
    const request = { inputMint: input.mint, outputMint: output.mint, inputAtoms };
    const requestedAt = now();
    const response = await orderGet(request, true, "jupiterz");
    if (response.kind !== "response" || response.status !== 200 || !response.body || typeof response.body !== "object") {
      throw new Error("canary-order-unavailable");
    }
    const raw = response.body as Record<string, unknown>;
    if (raw.router !== "jupiterz" || typeof raw.transaction !== "string") throw new Error("unsupported-canary-route");
    const providerRequestId = jupiterRequestId(raw.requestId);
    const inspection = await inspectJupiterDiagnosticOrder({ rpc, simulationRpc: rpc, raw, request,
      taker: config.wallet, input, output, observedAt: requestedAt, now });
    if (!("simulation" in inspection) || inspection.simulation?.status !== "verified" || !("effects" in inspection.simulation) ||
        !("providerExpiresAt" in inspection) || !inspection.providerExpiresAt ||
        inspection.lookupTableCount !== 0 || !("mints" in inspection)) {
      throw new Error("unverified-canary-order");
    }
    const expiresAt = Math.min(evidence.expiresAt, inspection.providerExpiresAt, inspection.mintEvidenceValidUntil, requestedAt + 30_000);
    if (now() >= expiresAt) throw new Error("expired-canary-order");
    const outputAtoms = String(u64(raw.outAmount));
    const minimumOutputAtoms = String(u64(raw.otherAmountThreshold));
    const mint = evidence.xstock.mint;
    const checkedAt = now();
    const scale = mintQuantityRatio("1", mint, checkedAt);
    if (!inspection.mints.some(row => row.mint === mint.mint && row.multiplier === mint.multiplier)) {
      throw new Error("changed-canary-mint-scale");
    }
    const shares = mintQuantityRatio(direction === "buy" ? outputAtoms : inputAtoms, mint, checkedAt);
    const cash = u64(direction === "buy" ? inputAtoms : outputAtoms);
    const terms = { network: config.network, assetMint: mint.mint, assetDecimals: mint.decimals, direction, inputAtoms,
      expectedOutputAtoms: outputAtoms, minimumOutputAtoms,
      quantityScale: { numerator: String(scale.numerator), denominator: String(scale.denominator) },
      effectivePrice: { numerator: String(cash * shares.denominator),
        denominator: String(shares.numerator * BigInt(10) ** BigInt(usdc.decimals)) },
      costs: { tradingRateBps: integer(raw.feeBps, 0, 10_000), userPayableAdditionalLamports: "0" },
    };
    if (typeof raw.priceImpact !== "number" || !Number.isFinite(raw.priceImpact) ||
        Math.ceil(Math.abs(raw.priceImpact) * 100) > canaryPolicy.maximumPriceImpactBps ||
        integer(raw.slippageBps, 0, 10_000) > canaryPolicy.maximumSlippageBps ||
        outputAtoms !== minimumOutputAtoms || terms.costs.tradingRateBps > canaryPolicy.maximumTradingRateBps ||
        u64(inspection.simulation.effects.feeLamports) > BigInt(canaryPolicy.maximumSponsorNetworkLamports) ||
        u64(inspection.simulation.effects.ata.rentLamports) > BigInt(canaryPolicy.maximumRentLamports) ||
        (direction === "sell" && u64(outputAtoms) > u64(canaryPolicy.maximumSettledVolumeUsdcAtoms) - u64(canaryPolicy.campaignCapitalAtoms))) {
      throw new Error("canary-order-outside-policy");
    }
    // Server-only diagnostic handoff. HTTP quote responses never call this reader.
    return { evidence, expiresAt, direction, assetId: asset.assetId, inputAtoms, outputAtoms, minimumOutputAtoms,
      display: validatedInvestmentDisplay({ terms, expiresAt }, mint, checkedAt),
      orderCosts: jupiterNetworkCosts(raw), slippageBps: integer(raw.slippageBps, 0, 10_000), priceImpactPercent: raw.priceImpact,
      terms, spendAccount: spend.account, providerRequestId, transaction: raw.transaction, inspection,
      profile: liveCanaryProfile, policy: canaryPolicy.version, eligibleForExecution: false as const };
  }
  return { authorize, balance, prepareOrder };
}

export type CanaryOrder = Awaited<ReturnType<ReturnType<typeof createCanaryReader>["prepareOrder"]>>;

export type CanaryBalance = Awaited<ReturnType<ReturnType<typeof createCanaryReader>["balance"]>>;
