import "server-only";
import { type NextRequest } from "next/server";
import { authenticationConfigured, verifyIdentity } from "@/lib/auth/server";
import { privateHeaders } from "@/lib/portfolio/api.mts";
import { getCanaryRuntime } from "@/lib/transactions/canary-runtime";
import { createJupiterQuoteLoader } from "@/lib/transactions/jupiter-quote.mts";
import { createJupiterQuoteTransport } from "@/lib/transactions/jupiter-quote-transport.mts";
import { createQuoteMintReader } from "@/lib/transactions/quote-mints.mts";
import { createXStockQuoteHandler } from "@/lib/transactions/xstocks-quote.mts";

const handle = createXStockQuoteHandler({ verify: verifyIdentity, readMints: createQuoteMintReader() });
let handleCanary: typeof handle | undefined;
export async function GET(request: NextRequest) {
  if (!authenticationConfigured()) {
    return Response.json({ error: "authentication_unavailable" }, { status: 503, headers: privateHeaders });
  }
  const runtime = await getCanaryRuntime();
  if (runtime) {
    handleCanary ??= createXStockQuoteHandler({ verify: verifyIdentity, readMints: createQuoteMintReader(runtime.rpc),
      load: createJupiterQuoteLoader(createJupiterQuoteTransport({ apiKey: () => runtime.config.jupiterApiKey })) });
  }
  return (runtime ? handleCanary! : handle)(request, request.cookies.get("privy-token")?.value);
}
