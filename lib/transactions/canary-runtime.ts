import "server-only";
import { createSolanaRpc } from "@solana/kit";
import postgres from "postgres";
import { assertRpcNetwork, walletNetworks } from "../portfolio/networks.mts";
import { createCanaryPortfolioLoader } from "../portfolio/api.mts";
import { createPortfolioReader } from "../portfolio/holdings.mts";
import { createInvestmentBalances } from "./investment-balances.mts";
import { createWalletResolver } from "../portfolio/wallets.mts";
import { mainnetPortfolioCatalog } from "../portfolio/mainnet-catalog.mts";
import { createCoinGeckoWalletPnlReader } from "../portfolio/coingecko-pnl.mts";
import { createJupiterCoordinator } from "./jupiter-request-coordinator.mts";
import { postgresJupiterQuota } from "./jupiter-postgres-quota.mts";
import { createJupiterDiagnosticOrderGet, createJupiterQuoteTransport } from "./jupiter-quote-transport.mts";
import { createManagedJupiterExecute, createJupiterStatusLookup } from "./jupiter-adapter.mts";
import { createCanaryInvestment } from "./canary-investment.mts";
import { createJupiterManagedTrading } from "./jupiter-managed-trading.mts";
import { assertCanarySchema, openCanaryStorage } from "./canary-storage.mts";
import { createCanaryReader, readCanaryConfiguration } from "./mainnet-canary.mts";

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
    const readPortfolio = async (wallet: string, minSlot?: bigint, scopeMint?: string) => readRpcPortfolio([wallet], mainnetPortfolioCatalog, minSlot, scopeMint);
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
    const investmentBalances = createInvestmentBalances(reader, canConfirm);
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
