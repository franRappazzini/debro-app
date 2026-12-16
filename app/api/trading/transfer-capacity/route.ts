import { type NextRequest } from "next/server";
import { createRequestLimit, privateHeaders } from "@/lib/portfolio/api.mts";
import { getCanaryRuntime } from "@/lib/transactions/canary-runtime";

const allow = createRequestLimit();
/**
 * Withdraw preflight: verifies the Privy session and the selected wallet
 * association, then reports whether an unresolved DeBro reservation still holds
 * funds. No balance is returned and nothing is transferred.
 */
export async function GET(request: NextRequest) {
  const json = (body: unknown, status: number) => Response.json(body, { status, headers: privateHeaders });
  const token = request.cookies.get("privy-token")?.value;
  if (!token) return json({ error: "unauthorized" }, 401);
  const wallet = request.nextUrl.searchParams.get("wallet");
  if (!wallet || request.nextUrl.searchParams.size !== 1) return json({ error: "invalid_request" }, 400);
  // Crypto transfers remain disabled until the Owner enables the existing
  // deployment flag. It is an activation flag, not proof of Vercel protection.
  if (process.env.DEBRO_CANARY_WITHDRAW_ENABLED !== "true") return json({ error: "unavailable" }, 404);
  try {
    const runtime = await getCanaryRuntime();
    if (!runtime) return json({ error: "unavailable" }, 404);
    const identity = await runtime.reader.authorize(token, wallet).catch(() => null);
    if (!identity) return json({ error: "unauthorized" }, 401);
    if (!allow(identity.userId)) return Response.json({ error: "rate_limited" }, { status: 429, headers: { ...privateHeaders, "Retry-After": "60" } });
    return json({ pendingOrders: await runtime.storage.hasHeldReservations(wallet) }, 200);
  } catch { return json({ error: "capacity_unavailable" }, 503); }
}
