import { address, createSolanaRpc } from "@solana/kit";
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

export const canaryPolicy = Object.freeze({
  version: "gecko-mainnet-draft-1",
  asset: asset.mint, router: "jupiterz", maximumUnresolved: 1, maximumTakerSolDebitLamports: "0",
  approved: false, approval: false, reservation: false, signing: false, execution: false, deposits: false, withdrawals: false,
} as const);

export function readCanaryConfiguration(env: Readonly<Record<string, string | undefined>>) {
  if (env.DEBRO_ENVIRONMENT === undefined && env.VERCEL_GIT_COMMIT_REF !== "gecko-mainnet") return null;
  if (env.DEBRO_ENVIRONMENT !== "gecko-mainnet" || env.VERCEL_ENV !== "preview" ||
      env.VERCEL_GIT_COMMIT_REF !== "gecko-mainnet" || env.DEBRO_CANARY_NETWORK !== "mainnet" ||
      env.DEBRO_CANARY_READ_ONLY !== "true") throw new Error("invalid-canary-environment");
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
  const appSecret = required("DEBRO_CANARY_PRIVY_APP_SECRET");
  const jupiterApiKey = required("DEBRO_CANARY_JUPITER_API_KEY");
  const coinGeckoApiKey = required("DEBRO_CANARY_COINGECKO_API_KEY");
  if (Object.keys(env).some(name => name.startsWith("DEBRO_CANARY_ENABLE_")) ||
      appId === env.NEXT_PUBLIC_PRIVY_APP_ID || appSecret === env.PRIVY_APP_SECRET ||
      databaseUrl === env.DATABASE_URL || jupiterApiKey === env.JUPITER_API_KEY ||
      coinGeckoApiKey === env.COINGECKO_API_KEY) throw new Error("mixed-canary-configuration");
  const ownerId = required("DEBRO_CANARY_OWNER_ID");
  const wallet = address(required("DEBRO_CANARY_WALLET"));
  if (!/^did:privy:[a-z0-9]+$/u.test(ownerId) || wallet === diagnosticWallet) throw new Error("invalid-canary-identity");
  return { environment: "gecko-mainnet", network: "mainnet", ownerId, wallet, appId, appSecret,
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
  rpc = createSolanaRpc(config.rpcUrl), now = Date.now,
  verify = createIdentityVerifier({ appId: config.appId, appSecret: config.appSecret }),
  associated = createWalletResolver({ appId: config.appId, appSecret: config.appSecret }),
  orderGet = createJupiterDiagnosticOrderGet(config.wallet, { apiKey: () => config.jupiterApiKey }),
}: {
  rpc?: CanaryRpc;
  now?: () => number;
  verify?: ReturnType<typeof createIdentityVerifier>;
  associated?: ReturnType<typeof createWalletResolver>;
  orderGet?: ReturnType<typeof createJupiterDiagnosticOrderGet>;
} = {}) {
  if (typeof window !== "undefined") throw new Error("canary-server-only");
  async function balance(token: string, selectedWallet: string) {
    const observedAt = now();
    const identity = await verify(token);
    if (!identity?.sessionId || identity.userId !== config.ownerId || selectedWallet !== config.wallet ||
        !Number.isSafeInteger(identity.expiresAt) || identity.expiresAt * 1000 <= observedAt || !(await associated(identity.userId)).includes(config.wallet)) {
      throw new Error("canary-wallet-unavailable");
    }
    const abortSignal = AbortSignal.timeout(6000);
    await assertRpcNetwork(rpc, network, abortSignal);
    const legs = [usdc, asset];
    const atas = await Promise.all(legs.map(leg => takerTokenAddress(config.wallet, leg)));
    const parsed = await rpc.getMultipleAccounts([...atas, ...legs.map(leg => address(leg.mint)), address(clockAddress)],
      { encoding: "jsonParsed", commitment: "finalized" }).send({ abortSignal });
    if (parsed.value.length !== 5) throw new Error("incomplete-canary-balance");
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
    if (direction !== "buy" && direction !== "sell") throw new Error("unsupported-canary-direction");
    const evidence = await balance(token, selectedWallet);
    const [input, output] = direction === "buy" ? [usdc, asset] : [asset, usdc];
    const spend = direction === "buy" ? evidence.usdc : evidence.xstock;
    if (!u64(inputAtoms) || u64(inputAtoms) > u64(spend.availableAtoms)) throw new Error("insufficient-canary-balance");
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
    if (!("simulation" in inspection) || inspection.simulation?.status !== "verified" ||
        !("providerExpiresAt" in inspection) || !inspection.providerExpiresAt ||
        inspection.lookupTableCount !== 0) {
      throw new Error("unverified-canary-order");
    }
    const expiresAt = Math.min(evidence.expiresAt, inspection.providerExpiresAt, inspection.mintEvidenceValidUntil, requestedAt + 30_000);
    if (now() >= expiresAt) throw new Error("expired-canary-order");
    const outputAtoms = String(u64(raw.outAmount));
    const minimumOutputAtoms = String(u64(raw.otherAmountThreshold));
    const mint = evidence.xstock.mint;
    const checkedAt = now();
    const scale = mintQuantityRatio("1", mint, checkedAt);
    const shares = mintQuantityRatio(direction === "buy" ? outputAtoms : inputAtoms, mint, checkedAt);
    const cash = u64(direction === "buy" ? inputAtoms : outputAtoms);
    const terms = { network: config.network, assetMint: mint.mint, assetDecimals: mint.decimals, direction, inputAtoms,
      expectedOutputAtoms: outputAtoms, minimumOutputAtoms,
      quantityScale: { numerator: String(scale.numerator), denominator: String(scale.denominator) },
      effectivePrice: { numerator: String(cash * shares.denominator),
        denominator: String(shares.numerator * BigInt(10) ** BigInt(usdc.decimals)) },
      costs: { tradingRateBps: integer(raw.feeBps, 0, 10_000), userPayableAdditionalLamports: "0" },
    };
    if (typeof raw.priceImpact !== "number" || !Number.isFinite(raw.priceImpact)) throw new Error("invalid-price-impact");
    // Server-only diagnostic handoff. HTTP quote responses never call this reader.
    return { evidence, expiresAt, direction, assetId: asset.assetId, inputAtoms, outputAtoms, minimumOutputAtoms,
      display: validatedInvestmentDisplay({ terms, expiresAt }, mint, checkedAt),
      orderCosts: jupiterNetworkCosts(raw), slippageBps: integer(raw.slippageBps, 0, 10_000), priceImpactPercent: raw.priceImpact,
      providerRequestId, transaction: raw.transaction, inspection, policy: canaryPolicy.version, eligibleForExecution: false as const };
  }
  return { balance, prepareOrder };
}

export type CanaryOrder = Awaited<ReturnType<ReturnType<typeof createCanaryReader>["prepareOrder"]>>;
