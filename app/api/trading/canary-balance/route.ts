import { requestToken } from "@/lib/auth/mobile.mts";
import { type NextRequest, connection } from "next/server";
import { createRequestLimit, privateHeaders } from "@/lib/portfolio/api.mts";
import { getCanaryRuntime } from "@/lib/transactions/canary-runtime";

import { investmentAsset } from "@/lib/transactions/mainnet-canary.mts";

const allow = createRequestLimit();
export async function GET(request: NextRequest) {
  await connection();
  const json = (body: unknown, status: number) => Response.json(body, { status, headers: privateHeaders });
  const token = requestToken(request, request.cookies.get("privy-token")?.value);
  if (!token) return json({ error: "unauthorized" }, 401);
  const { searchParams } = request.nextUrl;
  const wallet = searchParams.get("wallet");
  const asset = investmentAsset(searchParams.get("assetId") ?? "");
  if (!wallet || !asset || searchParams.size !== 2) return json({ error: "invalid_request" }, 400);
  try {
    const runtime = await getCanaryRuntime();
    if (!runtime) return json({ error: "unavailable" }, 404);
    const identity = await runtime.reader.authorize(token, wallet).catch(() => null);
    if (!identity) return json({ error: "unauthorized" }, 401);
    if (!allow(identity.userId)) return json({ error: "rate_limited" }, 429);
    return json(await runtime.investmentBalances(token, wallet, asset, identity), 200);
  } catch { return json({ error: "balance_unavailable" }, 503); }
}
