import { NextRequest, NextResponse, connection } from "next/server";
import { authenticationConfigured, verifyIdentity } from "@/lib/auth/server";
import { getMarketData } from "@/lib/market-data/server";
import { verifiedAssets } from "@/lib/market-data/verified-assets.mts";
import { privateHeaders } from "@/lib/portfolio/api.mts";

const knownAssets = new Set(verifiedAssets.map(asset => asset.assetId));
export async function GET(request: NextRequest) {
  await connection();
  const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: privateHeaders });
  if (!authenticationConfigured()) return json({ error: "authentication_unavailable" }, 503);
  const authorization = request.headers.get("authorization");
  const token = authorization !== null ? /^Bearer ([^\s]+)$/u.exec(authorization)?.[1] : request.cookies.get("privy-token")?.value;
  if (!await verifyIdentity(token)) return json({ error: "unauthorized" }, 401);
  const params = request.nextUrl.searchParams;
  const assets = params.getAll("asset");
  const ids = [...new Set(assets)];
  const history = params.getAll("history");
  if (assets.length > 25 || history.length > 1 || history.some(value => value !== "0") ||
    [...params.keys()].some(key => key !== "asset" && key !== "history") || ids.some(id => !knownAssets.has(id))) {
    return json({ error: "invalid_request" }, 400);
  }
  try {
    return json(await getMarketData(ids.length ? ids : undefined, { includeHistory: history.length === 0 }));
  } catch {
    return json({ error: "market_data_unavailable" }, 503);
  }
}
