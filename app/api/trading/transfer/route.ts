import { type NextRequest } from "next/server";
import { createRequestLimit, privateHeaders } from "@/lib/portfolio/api.mts";
import { getCanaryRuntime } from "@/lib/transactions/canary-runtime";
import { handleTransfer } from "@/lib/transactions/transfer-http.mts";

// Status polling is bounded to ~30s with backoff; this generous per-user
// window still limits abuse without throttling a normal transfer.
const allow = createRequestLimit(Date.now, 60);
/**
 * Transfer funds for the selected associated wallet. Preparation, signed
 * packet submission and status reads share one authenticated endpoint; the
 * capability stays disabled until the Owner enables the deployment flag.
 */
export async function POST(request: NextRequest) {
  if (process.env.DEBRO_CANARY_WITHDRAW_ENABLED !== "true") {
    return Response.json({ error: "unavailable" }, { status: 404, headers: privateHeaders });
  }
  return handleTransfer(request, request.cookies.get("privy-token")?.value, async () => {
    const runtime = await getCanaryRuntime();
    if (!runtime) return null;
    return { rpc: runtime.rpc, authorize: runtime.reader.authorize,
      hasHeldReservations: runtime.storage.hasHeldReservations, readPortfolio: runtime.readPortfolio };
  }, allow);
}
