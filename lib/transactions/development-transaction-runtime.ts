import "server-only";
import type { Slot } from "@solana/kit";
import { PrivyClient } from "@privy-io/node";
import { createIdentityVerifier } from "../auth/identity.mts";
import { createCanaryPortfolioLoader } from "../portfolio/api.mts";
import { developmentPrivyOptions } from "../portfolio/development-mainnet.mts";
import { createPortfolioReader } from "../portfolio/holdings.mts";
import { mainnetPortfolioCatalog } from "../portfolio/mainnet-catalog.mts";
import { assertRpcNetwork, walletNetworks } from "../portfolio/networks.mts";
import { createWalletKindResolver } from "../portfolio/wallets.mts";
import { createCanaryInvestment } from "./canary-investment.mts";
import { readDevelopmentTransactionProfile } from "./development-transaction-profile.mts";
import { createDevelopmentTransactionRpc } from "./development-transaction-rpc.mts";
import { openDevelopmentTransactionStorage } from "./development-transaction-storage.mts";
import { developmentBalanceFloor } from "./development-wallet-handover.mts";
import { createInvestmentBalances } from "./investment-balances.mts";
import { createJupiterManagedTrading } from "./jupiter-managed-trading.mts";
import { createJupiterDiagnosticOrderGet, createJupiterQuoteTransport } from "./jupiter-quote-transport.mts";
import { createCanaryReader } from "./mainnet-canary.mts";

type Profile = NonNullable<ReturnType<typeof readDevelopmentTransactionProfile>>;
type Provider = {
  readonly orderGet: (wallet: string) => ReturnType<typeof createJupiterDiagnosticOrderGet>;
  readonly quoteTransport: ReturnType<typeof createJupiterQuoteTransport>;
  readonly execute: NonNullable<Parameters<typeof createCanaryInvestment>[4]>;
  readonly allowsDispatch: () => boolean;
};

export async function openDevelopmentMainnetRuntime(profile: Omit<Profile, "floor"> & { floor?: Slot }, provider: Provider | null) {
  if (profile.mode === "intake" && (profile.floor === undefined || !provider || !provider.allowsDispatch())) throw new Error("development-provider-unavailable");
  const canTrade = () => profile.mode === "intake" && Date.now() < profile.expiresAt && provider?.allowsDispatch() === true;
  const privileges = developmentPrivyOptions(profile.configuration);
  const rpc = createDevelopmentTransactionRpc(profile.configuration.rpcUrl, canTrade);
  // Reject wrong runtime credentials before opening the database.
  const [app] = await Promise.all([
    new PrivyClient({ ...privileges, timeout: 6_000, maxRetries: 0 }).apps().getSettings(),
    assertRpcNetwork(rpc, walletNetworks.mainnet, AbortSignal.timeout(6_000)),
  ]);
  if (app.id !== profile.configuration.appId || Date.now() >= profile.expiresAt) throw new Error("development-runtime-verification-failed");

  const { sql, storage } = await openDevelopmentTransactionStorage(process.env, profile.configuration.appId, rpc);
  try {
    const config = { ...profile.configuration, jupiterApiKey: "", get tradingEnabled() { return canTrade(); } };
    const verify = createIdentityVerifier(privileges);
    const associated = createWalletKindResolver(privileges);
    const resolveWallets = async (userId: string) => [...(await associated(userId)).keys()];
    const latestFinalizedSlot = async (wallet: string) => {
      const local = await storage.latestFinalizedSlot(wallet);
      return profile.floor === undefined ? local : developmentBalanceFloor(profile.floor, local);
    };
    const orderGet: Provider["orderGet"] = provider?.orderGet ?? (() => async () => ({ kind: "missing-credentials" }));
    const execute: Provider["execute"] = async request => canTrade() && provider
      ? provider.execute(request) : { kind: "ambiguous", reason: "transport" };
    const reader = createCanaryReader(config, storage.heldAtoms, { rpc, verify, associated, latestFinalizedSlot, orderGet });
    const investment = createCanaryInvestment(config, reader, storage, rpc, execute);
    // Development uses the exact-consent journal for managed execution. The
    // Swap mount selects this service only for the existing external-wallet path.
    const managedTrading = createJupiterManagedTrading({ config, reader, sql, rpc, orderGet,
      execute, statusLookup: async () => null });
    const read = createPortfolioReader(rpc, walletNetworks.mainnet);
    const portfolio = createCanaryPortfolioLoader({ resolve: resolveWallets, read: async (wallet, minSlot, mint) => {
      const latest = await latestFinalizedSlot(wallet);
      const floor = latest !== null && (minSlot === undefined || latest > minSlot) ? latest : minSlot;
      return read([wallet], mainnetPortfolioCatalog, floor, mint);
    } });
    if (Date.now() >= profile.expiresAt || (profile.mode === "intake" && !canTrade())) {
      throw new Error("development-runtime-verification-failed");
    }
    return { rpc, reader, storage, resolveWallets, investment, managedTrading, portfolio, approvalExpiresAt: profile.expiresAt,
      investmentBalances: createInvestmentBalances(reader, canTrade),
      quoteTransport: provider?.quoteTransport ?? createJupiterQuoteTransport() };
  } catch {
    await sql.end({ timeout: 1 }).catch(() => {});
    throw new Error("development-runtime-verification-failed");
  }
}
