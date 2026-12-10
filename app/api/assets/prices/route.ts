import { NextRequest, NextResponse, connection } from "next/server";
import { authenticationConfigured, verifyIdentity } from "@/lib/auth/server";
import { getCatalog, getReferencePrices } from "@/lib/xstocks/server";
import { readPriceIds } from "@/lib/xstocks/prices.mts";
export async function GET(request: NextRequest) {
  await connection();
  const headers = { "Cache-Control": "private, no-store, max-age=0", Vary: "Cookie, Authorization" };
  if (!authenticationConfigured()) return NextResponse.json({ error: "authentication_unavailable" }, { status: 503, headers });
  const authorization = request.headers.get("authorization");
  const token = authorization !== null ? /^Bearer ([^\s]+)$/u.exec(authorization)?.[1] : request.cookies.get("privy-token")?.value;
  if (!await verifyIdentity(token)) return NextResponse.json({ error: "unauthorized" }, { status: 401, headers });
  const ids = readPriceIds(request.nextUrl.searchParams);
  if (!ids) return NextResponse.json({ error: "invalid_assets" }, { status: 400, headers });
  try {
    const catalog = await getCatalog();
    if (catalog.status !== "fresh") return NextResponse.json({ error: "catalog_unavailable" }, { status: 503, headers });
    const requested = new Set(ids);
    const assets = catalog.assets.filter(asset => requested.has(asset.id));
    const quotes = await getReferencePrices(assets);
    return NextResponse.json({ currency: "USD", indicative: true, checkedAt: Date.now(), quotes }, { headers });
  } catch {
    return NextResponse.json({ error: "prices_unavailable" }, { status: 503, headers });
  }
}
