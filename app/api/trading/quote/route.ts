import "server-only";
import { type NextRequest } from "next/server";
import { authenticationConfigured, verifyIdentity } from "@/lib/auth/server";
import { privateHeaders } from "@/lib/portfolio/api.mts";
import { createXStockQuoteHandler } from "@/lib/transactions/xstocks-quote.mts";

const handle = createXStockQuoteHandler({ verify: verifyIdentity });
export async function GET(request: NextRequest) {
  if (!authenticationConfigured()) {
    return Response.json({ error: "authentication_unavailable" }, { status: 503, headers: privateHeaders });
  }
  return handle(request, request.cookies.get("privy-token")?.value);
}
