import { type NextRequest, connection } from "next/server";
import { cgGet } from "@/lib/market-data/coingecko/client.mts";
import { getReferenceCostProvider } from "@/lib/market-data/reference-cost-provider";
import type { JupiterCostReference } from "@/lib/transactions/settled-cost-reference.mts";
import { object } from "@/lib/xstocks/catalog.mts";
import { createRequestLimit, privateHeaders } from "@/lib/portfolio/api.mts";
import { verifyIdentity } from "@/lib/auth/server";
import { getMainnetTradingRuntime } from "@/lib/transactions/mainnet-trading-runtime";

const allow = createRequestLimit();
export async function GET(request: NextRequest) {
  await connection();
  const json = (body: unknown, status: number) => Response.json(body, { status, headers: privateHeaders });
  if (request.nextUrl.search) return json({ error: "invalid_request" }, 400);
  const token = request.cookies.get("privy-token")?.value;
  if (!token) return json({ error: "unauthorized" }, 401);
  try {
    if (await getReferenceCostProvider() === "jupiter-price-v3") {
      const identity = await verifyIdentity(token);
      if (!identity || identity.expiresAt * 1000 <= Date.now()) return json({ error: "unauthorized" }, 401);
      if (!allow(identity.userId)) return json({ error: "rate_limited" }, 429);
      // No production source yet proves exact mint basis and observation time.
      // Keep the settled SOL display and avoid reserving GETs for unusable prices.
      return json({ provider: "jupiter-price-v3", sol: null, usdc: null } satisfies JupiterCostReference, 200);
    }
    const runtime = await getMainnetTradingRuntime("recovery");
    if (!runtime) return json({ error: "unavailable" }, 404);
    const identity = await verifyIdentity(token);
    if (!identity) return json({ error: "unauthorized" }, 401);
    if (!allow(identity.userId)) return json({ error: "rate_limited" }, 429);
    const data = object(await cgGet("/simple/price?ids=solana%2Cusd-coin&vs_currencies=usd&include_last_updated_at=true"));
    const sol = object(data.solana), usdc = object(data["usd-coin"]), now = Date.now();
    for (const row of [sol, usdc]) if (typeof row.usd !== "number" || !Number.isFinite(row.usd) || row.usd <= 0 || typeof row.last_updated_at !== "number" || row.last_updated_at * 1000 > now + 5000 || now - row.last_updated_at * 1000 > 120_000) throw new Error("stale-price");
    if (identity.expiresAt * 1000 <= Date.now()) throw new Error("session-expired");
    return json({ solUsd: sol.usd, usdcUsd: usdc.usd }, 200);
  } catch { return json({ error: "prices_unavailable" }, 503); }
}
