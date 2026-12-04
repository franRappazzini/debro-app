import { type NextRequest } from "next/server";
import { createRequestLimit, privateHeaders } from "@/lib/portfolio/api.mts";
import { getCanaryRuntime } from "@/lib/transactions/canary-runtime";

const allow = createRequestLimit();
export async function GET(request: NextRequest) {
  const json = (body: unknown, status: number) => Response.json(body, { status, headers: privateHeaders });
  if (request.nextUrl.search) return json({ error: "invalid_request" }, 400);
  const token = request.cookies.get("privy-token")?.value;
  if (!token) return json({ error: "unauthorized" }, 401);
  try {
    const runtime = await getCanaryRuntime();
    if (!runtime?.config.capabilities.balances) return json({ error: "unavailable" }, 404);
    const identity = await runtime.reader.authorize(token, runtime.config.wallet);
    if (!allow(identity.userId)) return json({ error: "rate_limited" }, 429);
    return json(await runtime.investmentBalances(token), 200);
  } catch { return json({ error: "balance_unavailable" }, 503); }
}
