import { NextRequest, NextResponse } from "next/server";
import { authenticationConfigured, verifyIdentity } from "@/lib/auth/server";
import { getCatalog } from "@/lib/xstocks/server";
import { createWalletResolver } from "@/lib/portfolio/wallets.mts";
import { createPortfolioReader } from "@/lib/portfolio/holdings.mts";
import { createPortfolioHandler, privateHeaders } from "@/lib/portfolio/api.mts";

let resolveWallets: ReturnType<typeof createWalletResolver> | undefined;
const readPortfolio = createPortfolioReader();
const handle = createPortfolioHandler({ verify: verifyIdentity, load: async userId => {
  resolveWallets ??= createWalletResolver({ appId: process.env.NEXT_PUBLIC_PRIVY_APP_ID!, appSecret: process.env.PRIVY_APP_SECRET! });
  const wallets = await resolveWallets(userId);
  return readPortfolio(wallets, await getCatalog().catch(() => null));
} });
export async function GET(request: NextRequest) {
  if (!authenticationConfigured()) return NextResponse.json({ error: "authentication_unavailable" }, { status: 503, headers: privateHeaders });
  return handle(request, request.cookies.get("privy-token")?.value);
}
