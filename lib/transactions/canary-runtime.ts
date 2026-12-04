import "server-only";
import { createSolanaRpc } from "@solana/kit";
import postgres from "postgres";
import { assertRpcNetwork, walletNetworks } from "../portfolio/networks.mts";
import { createPortfolioReader, type Portfolio } from "../portfolio/holdings.mts";
import { verifiedAssets } from "../market-data/verified-assets.mts";
import type { Asset } from "../xstocks/catalog.mts";
import { createJupiterCoordinator } from "./jupiter-request-coordinator.mts";
import { postgresJupiterQuota } from "./jupiter-postgres-quota.mts";
import { createJupiterDiagnosticOrderGet, createJupiterQuoteTransport } from "./jupiter-quote-transport.mts";
import { createCanaryInvestment } from "./canary-investment.mts";
import { openCanaryStorage } from "./canary-storage.mts";
import { canaryAsset, createCanaryReader, readCanaryConfiguration } from "./mainnet-canary.mts";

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
    const storage = await openCanaryStorage(sql, config.appId);
    const [schema] = await sql`SELECT to_regclass('debro_transactions.canary_one_unresolved') IS NOT NULL AS ready,
      to_regclass('debro_transactions.canary_one_dispatchable_continuation') IS NOT NULL AS general_ready`;
    if (!schema?.ready || config.executionPolicy?.approved && !schema.general_ready) throw new Error("canary-journal-migration-required");
    // The isolated Preview database owns one main bucket across its serverless
    // instances and keys. Use an Owner-provisioned organization allocation when known.
    const capacity = process.env.DEBRO_CANARY_JUPITER_REQUESTS_PER_MINUTE ?? "30";
    if (!/^\d{1,4}$/u.test(capacity)) throw new Error("invalid-jupiter-capacity");
    const coordinator = createJupiterCoordinator(postgresJupiterQuota(sql, config.environment + ":main"), Number(capacity));
    const jupiter = { apiKey: () => config.jupiterApiKey, coordinator };
    const quoteTransport = createJupiterQuoteTransport(jupiter);
    const reader = createCanaryReader(config, storage.heldAtoms, { rpc, latestFinalizedSlot: storage.latestFinalizedSlot,
      orderGet: createJupiterDiagnosticOrderGet(config.wallet, jupiter) });
    const readPortfolio = createPortfolioReader(rpc, walletNetworks.mainnet);
    const investment = createCanaryInvestment(config, reader, storage, rpc);
    const { canConfirm } = investment;
    async function portfolio(token: string): Promise<Portfolio> {
      const balance = await reader.balance(token, config.wallet);
      const result = await readPortfolio([config.wallet], mainnetCatalog);
      if (Date.now() >= balance.expiresAt) throw new Error("stale-portfolio-evidence");
      const { clock, ...mint } = balance.xstock.mint;
      const evidence = { cluster: "mainnet", wallet: balance.wallet,
        verifiedAt: balance.observedAt, validUntil: balance.expiresAt } as const;
      return { ...result, associatedWallets: [balance.wallet], fetchedAt: balance.observedAt, fundsStatus: "fresh",
        usdcAvailableAtoms: balance.usdc.availableAtoms,
        walletBalances: [{ address: balance.wallet, solLamports: result.solLamports!,
          usdcTotalAtoms: result.usdcTotalAtoms!, usdcAvailableAtoms: balance.usdc.availableAtoms }],
        investmentBalances: { assetId: canaryAsset.assetId, planningAvailable: config.capabilities.orders, confirmationAvailable: canConfirm(),
          buy: { ...evidence, mint: balance.usdc.mint.mint, availableAtoms: balance.usdc.availableAtoms },
          sell: { ...evidence, mint: mint.mint, availableAtoms: balance.xstock.availableAtoms,
            mintEvidence: { ...mint, clock: { ...clock, slot: String(clock.slot), unixTimestamp: String(clock.unixTimestamp) } } },
        },
      };
    }
    return { config, rpc, storage, reader, portfolio, investment, quoteTransport };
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
