import "server-only";
import { createSolanaRpc } from "@solana/kit";
import postgres from "postgres";
import { assertRpcNetwork, walletNetworks } from "../portfolio/networks.mts";
import { createCanaryPortfolioLoader } from "../portfolio/api.mts";
import { createPortfolioReader } from "../portfolio/holdings.mts";
import { verifiedAssets } from "../market-data/verified-assets.mts";
import { createWalletResolver } from "../portfolio/wallets.mts";
import type { Asset } from "../xstocks/catalog.mts";
import { createCoinGeckoWalletPnlReader } from "../portfolio/coingecko-pnl.mts";
import { createJupiterCoordinator } from "./jupiter-request-coordinator.mts";
import { postgresJupiterQuota } from "./jupiter-postgres-quota.mts";
import { createJupiterDiagnosticOrderGet, createJupiterQuoteTransport } from "./jupiter-quote-transport.mts";
import { createManagedJupiterExecute, createJupiterStatusLookup } from "./jupiter-adapter.mts";
import { createCanaryInvestment } from "./canary-investment.mts";
import { createJupiterManagedTrading } from "./jupiter-managed-trading.mts";
import { assertCanarySchema, openCanaryStorage } from "./canary-storage.mts";
import { createCanaryReader, readCanaryConfiguration } from "./mainnet-canary.mts";

const mainnetCatalog = { cluster: "mainnet", status: "fresh", assets: verifiedAssets.map((asset): Asset => ({
  id: asset.assetId, issuerId: asset.assetId, ticker: asset.symbol, name: asset.name, underlying: "",
  exchange: null, type: asset.classification === "unknown" ? null : asset.classification,
  logo: null, priceUsd: null, change: null, tokenIsin: "", underlyingIsin: asset.underlyingIsin, description: "",
  mint: asset.mint, decimals: asset.decimals, tokenProgram: asset.tokenProgram, verification: "verified", halted: false,
})) } as const;

let runtime: ReturnType<typeof openRuntime> | undefined;

async function openRuntime(config: NonNullable<ReturnType<typeof readCanaryConfiguration>>) {
  const rpc = createSolanaRpc(config.rpcUrl);
  const sql = postgres(config.databaseUrl, { max: 2, connect_timeout: 6, idle_timeout: 20, prepare: false });
  try {
    await assertRpcNetwork(rpc, walletNetworks.mainnet, AbortSignal.timeout(6000));
    const storage = await openCanaryStorage(sql, config.appId, Date.now, rpc);
    await assertCanarySchema(sql, true);
    // The isolated Preview database owns one main bucket across its serverless
    // instances and keys. Use an Owner-provisioned organization allocation when known.
    const capacity = process.env.DEBRO_CANARY_JUPITER_REQUESTS_PER_MINUTE ?? "30";
    if (!/^\d{1,4}$/u.test(capacity)) throw new Error("invalid-jupiter-capacity");
    // The coordinator also honors a provider-advertised organisation limit
    // recorded in the shared state when it is below this configured allowance.
    const coordinator = createJupiterCoordinator(postgresJupiterQuota(sql, config.environment + ":main"), Number(capacity));
    const jupiter = { apiKey: () => config.jupiterApiKey, coordinator };
    const quoteTransport = createJupiterQuoteTransport(jupiter);
    const reader = createCanaryReader(config, storage.heldAtoms, { rpc, latestFinalizedSlot: storage.latestFinalizedSlot,
      orderGet: wallet => createJupiterDiagnosticOrderGet(wallet, jupiter) });
    const readRpcPortfolio = createPortfolioReader(rpc, walletNetworks.mainnet);
    const readPortfolio = async (wallet: string, minSlot?: bigint, scopeMint?: string) => readRpcPortfolio([wallet], mainnetCatalog, minSlot, scopeMint);
    const readPnl = createCoinGeckoWalletPnlReader();
    const investment = createCanaryInvestment(config, reader, storage, rpc);
    const managedTrading = createJupiterManagedTrading({
      config, reader, sql, rpc, orderGet: wallet => createJupiterDiagnosticOrderGet(wallet, jupiter),
      execute: createManagedJupiterExecute(config.jupiterApiKey),
      statusLookup: createJupiterStatusLookup(rpc),
    });
    const { canConfirm } = investment;
    const resolveWallets = createWalletResolver({ appId: config.appId, appSecret: config.appSecret });
    const portfolio = createCanaryPortfolioLoader({ resolve: resolveWallets, read: readPortfolio });
    async function investmentBalances(token: string, wallet: string, asset: typeof verifiedAssets[number],
      identity?: Awaited<ReturnType<typeof reader.authorize>>) {
      const balance = await reader.balance(token, wallet, asset, undefined, identity);
      if (Date.now() >= balance.expiresAt) throw new Error("stale-balance-evidence");
      const { clock, ...mint } = balance.xstock.mint;
      const evidence = { cluster: "mainnet", wallet: balance.wallet,
        verifiedAt: balance.observedAt, validUntil: balance.expiresAt } as const;
      return { assetId: asset.assetId, planningAvailable: true, confirmationAvailable: canConfirm(),
        buy: { ...evidence, mint: balance.usdc.mint.mint, availableAtoms: balance.usdc.availableAtoms },
        sell: { ...evidence, mint: mint.mint, availableAtoms: balance.xstock.availableAtoms,
          mintEvidence: { ...mint, clock: { ...clock, slot: String(clock.slot), unixTimestamp: String(clock.unixTimestamp) } } },
      };
    }
    return { rpc, storage, reader, portfolio, readPortfolio, resolveWallets, investmentBalances, investment, managedTrading,
      quoteTransport, readPnl };
  } catch {
    await sql.end({ timeout: 1 });
    throw new Error("canary-runtime-verification-failed");
  }
}

export function getCanaryRuntime() {
  const config = readCanaryConfiguration(process.env);
  if (!config) return null;
  runtime ??= openRuntime(config).catch(error => {
    runtime = undefined;
    throw error;
  });
  return runtime;
}
