import { readCanaryConfiguration } from "@/lib/transactions/mainnet-canary.mts";
import { getCanaryRuntime } from "@/lib/transactions/canary-runtime";
import { NextRequest, NextResponse } from "next/server";
import { authenticationConfigured, verifyIdentity } from "@/lib/auth/server";
import { getCatalog } from "@/lib/xstocks/server";
import { createWalletResolver } from "@/lib/portfolio/wallets.mts";
import { createPortfolioReader } from "@/lib/portfolio/holdings.mts";
import { createPortfolioHandler, createAssociatedPortfolioLoader, createRequestLimit, privateHeaders } from "@/lib/portfolio/api.mts";

let resolveWallets: ReturnType<typeof createWalletResolver> | undefined;
const readPortfolio = createPortfolioReader();
const load = createAssociatedPortfolioLoader({ resolve: userId => {
  resolveWallets ??= createWalletResolver({ appId: process.env.NEXT_PUBLIC_PRIVY_APP_ID!, appSecret: process.env.PRIVY_APP_SECRET! });
  return resolveWallets(userId);
}, catalog: getCatalog, read: readPortfolio });
const allowCanary = createRequestLimit();
const handle = createPortfolioHandler({ verify: verifyIdentity, load });
export async function GET(request: NextRequest) {
  if (!authenticationConfigured()) return NextResponse.json({ error: "authentication_unavailable" }, { status: 503, headers: privateHeaders });
  const token = request.cookies.get("privy-token")?.value;
  const config = readCanaryConfiguration(process.env);
  if (!config) return handle(request, token);
  const authorization = request.headers.get("authorization");
  const selectedToken = authorization === null ? token : /^Bearer ([^\s]+)$/u.exec(authorization)?.[1];
  const handleCanary = createPortfolioHandler({ verify: verifyIdentity, allow: allowCanary,
    load: async () => {
      if (!config.capabilities.balances) return {
        cluster: "mainnet", walletCount: 0, positions: [], fetchedAt: Date.now(),
        status: "fresh", fundsStatus: "disabled", positionsStatus: "unavailable",
      };
      const runtime = await getCanaryRuntime();
      if (!runtime) throw new Error("canary-runtime-unavailable");
      return runtime.portfolio(selectedToken!);
    },
  });
  return handleCanary(request, token);
}
