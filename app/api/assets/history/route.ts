import { NextRequest, connection } from "next/server";
import { authenticationConfigured, verifyIdentity } from "@/lib/auth/server";
import { cgGet } from "@/lib/market-data/coingecko/client.mts";
import { createChartHistoryHandler } from "@/lib/market-data/chart-history.mts";

const handle = createChartHistoryHandler({
  configured: authenticationConfigured,
  verify: verifyIdentity,
  fetchChart: (asset, days) =>
    cgGet(`/coins/${encodeURIComponent(asset.coinGeckoId)}/market_chart?vs_currency=usd&days=${days}`),
});

export async function GET(request: NextRequest) {
  await connection();
  const authorization = request.headers.get("authorization");
  const token =
    authorization !== null
      ? /^Bearer ([^\s]+)$/u.exec(authorization)?.[1]
      : request.cookies.get("privy-token")?.value;
  return handle(request, token);
}
