import type { NextRequest } from "next/server";
import { isAddress } from "@solana/kit";
import { verifyIdentity } from "@/lib/auth/server";
import { createRequestLimit, privateHeaders } from "@/lib/portfolio/api.mts";
import { getCanaryRuntime } from "@/lib/transactions/canary-runtime";

const allow = createRequestLimit();

export async function GET(request: NextRequest) {
  const json = (body: unknown, status: number) => Response.json(body, { status, headers: privateHeaders });
  const mint = request.nextUrl.searchParams.get("mint");
  if (!mint || !isAddress(mint)) return json({ error: "invalid_mint" }, 400);
  const token = request.cookies.get("privy-token")?.value;
  if (!token) return json({ error: "unauthorized" }, 401);
  try {
    const identity = await verifyIdentity(token);
    if (!identity || identity.expiresAt * 1000 <= Date.now()) return json({ error: "unauthorized" }, 401);
    const runtime = await getCanaryRuntime();
    if (!runtime?.config.capabilities.balances) return json({ error: "prices_unavailable" }, 404);
    if (identity.userId !== runtime.config.ownerId) return json({ error: "unauthorized" }, 403);
    if (!allow(identity.userId)) return json({ error: "rate_limited" }, 429);
    const price = await runtime.portfolioPrice(mint);
    if (identity.expiresAt * 1000 <= Date.now()) return json({ error: "unauthorized" }, 401);
    return price ? json(price, 200) : json({ error: "prices_unavailable" }, 503);
  } catch {
    return json({ error: "prices_unavailable" }, 503);
  }
}
