import { readCanaryConfiguration } from "@/lib/transactions/mainnet-canary.mts";
import { getCanaryRuntime } from "@/lib/transactions/canary-runtime";
import { NextRequest, NextResponse, connection } from "next/server";
import { authenticationConfigured, verifyIdentity } from "@/lib/auth/server";
import { sessionCacheScope } from "@/lib/auth/identity.mts";
import { getCatalog } from "@/lib/xstocks/server";
import { createWalletResolver } from "@/lib/portfolio/wallets.mts";
import { createPortfolioReader } from "@/lib/portfolio/holdings.mts";
import { createPortfolioHandler, createAssociatedPortfolioLoader, createRequestLimit, privateHeaders } from "@/lib/portfolio/api.mts";
import { investmentAsset } from "@/lib/transactions/mainnet-canary.mts";
import { developmentPrivyOptions, readDevelopmentMainnetConfiguration } from "@/lib/portfolio/development-mainnet.mts";
import { createDevelopmentPortfolioHandler } from "@/lib/portfolio/development-portfolio.mts";

let resolveWallets: ReturnType<typeof createWalletResolver> | undefined;
let resolveMainnetWallets: ReturnType<typeof createWalletResolver> | undefined;
let resolveDevelopmentWallets: ReturnType<typeof createWalletResolver> | undefined;
let handleDevelopment: ReturnType<typeof createDevelopmentPortfolioHandler> | undefined;
const readPortfolio = createPortfolioReader();
const resolve = (userId: string) => {
  resolveWallets ??= createWalletResolver({ appId: process.env.NEXT_PUBLIC_PRIVY_APP_ID!, appSecret: process.env.PRIVY_APP_SECRET! });
  return resolveWallets(userId);
};
const load = createAssociatedPortfolioLoader({ resolve, catalog: getCatalog, read: readPortfolio });
const allowAssociation = createRequestLimit();
const allowCanary = createRequestLimit();
const handle = createPortfolioHandler({ verify: verifyIdentity, load });
export async function GET(request: NextRequest) {
  await connection();
  if (!authenticationConfigured()) return NextResponse.json({ error: "authentication_unavailable" }, { status: 503, headers: privateHeaders });
  const token = request.cookies.get("privy-token")?.value;
  const development = readDevelopmentMainnetConfiguration(process.env);
  const developmentMainnet = development.status === "ready";
  const config = developmentMainnet ? null : readCanaryConfiguration(process.env);
  const authorization = request.headers.get("authorization");
  const selectedToken = authorization === null ? token : /^Bearer ([^\s]+)$/u.exec(authorization)?.[1];
  if (request.nextUrl.search === "?view=association") {
    const json = (body: unknown, status: number) => NextResponse.json(body, { status, headers: privateHeaders });
    try {
      const identity = await verifyIdentity(selectedToken);
      if (!identity || identity.expiresAt * 1000 <= Date.now()) return json({ error: "unauthorized" }, 401);
      if (!allowAssociation(identity.userId)) return json({ error: "rate_limited" }, 429);
      // Receipt only needs verified Privy association and the configured network.
      // Portfolio refresh verifies the RPC cluster separately before reading balances.
      const resolver = developmentMainnet
        ? (resolveDevelopmentWallets ??= createWalletResolver(developmentPrivyOptions(development)))
        : config
        ? (resolveMainnetWallets ??= createWalletResolver({ appId: config.appId, appSecret: config.appSecret }))
        : resolve;
      const wallets = await resolver(identity.userId);
      if (identity.expiresAt * 1000 <= Date.now()) return json({ error: "unauthorized" }, 401);
      const association = { associatedWallets: wallets, associationVerifiedAt: Date.now() };
      if (developmentMainnet) return json({ ...association, sessionScope: sessionCacheScope(identity), expiresAt: identity.expiresAt,
        network: development.network, mainnetFunding: false, mainnetWithdraw: false }, 200);
      if (!config) return json(association, 200);
      return json({ ...association, sessionScope: sessionCacheScope(identity), expiresAt: identity.expiresAt,
        network: config.network,
        mainnetFunding: process.env.DEBRO_CANARY_AUDIT_ACCESS === "protected-owner-only",
        // Solana crypto transfers only (never fiat payouts); off until the
        // Owner reviews and enables the existing deployment flag. This is an
        // activation flag, not evidence that the Preview is Vercel-protected.
        mainnetWithdraw: process.env.DEBRO_CANARY_WITHDRAW_ENABLED === "true",
      }, 200);
    } catch {
      return json({ error: "association_unavailable" }, 503);
    }
  }
  const developmentRuntime = developmentMainnet ? await import("@/lib/transactions/mainnet-trading-runtime") : null;
  const developmentRecovery = developmentRuntime?.developmentTradingMode() != null;
  if (developmentMainnet && !developmentRecovery) {
    handleDevelopment ??= createDevelopmentPortfolioHandler(development, {
      verify: verifyIdentity,
      resolve: resolveDevelopmentWallets ??= createWalletResolver(developmentPrivyOptions(development)),
    });
    return handleDevelopment(request, token);
  }
  if (!config && !developmentRecovery) return handle(request, token);
  const selectedWallet = request.nextUrl.searchParams.get("wallet") ?? undefined;
  const minSlot = request.nextUrl.searchParams.get("minSlot") ?? undefined;
  const assetId = request.nextUrl.searchParams.get("asset") ?? undefined;
  const handleCanary = createPortfolioHandler({ verify: verifyIdentity, allow: allowCanary, selectedWallet, minSlot, assetId,
    load: async userId => {
      const runtime = await (developmentRecovery ? developmentRuntime!.getMainnetTradingRuntime("recovery") : getCanaryRuntime());
      if (!runtime) throw new Error("canary-runtime-unavailable");
      if (!selectedWallet) return { cluster: "mainnet", walletCount: (await runtime.resolveWallets(userId)).length,
        positions: [], fetchedAt: Date.now(), status: "fresh", fundsStatus: "unavailable", positionsStatus: "unavailable" };
      const asset = assetId === undefined ? undefined : investmentAsset(assetId);
      if (assetId !== undefined && !asset) throw new Error("unsupported-asset");
      return runtime.portfolio(userId, selectedWallet, minSlot === undefined ? undefined : BigInt(minSlot), asset?.mint);
    },
  });
  return handleCanary(request, token);
}
