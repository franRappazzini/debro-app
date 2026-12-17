import "server-only";
import { type NextRequest, connection } from "next/server";
import { authenticationConfigured, verifyIdentity } from "@/lib/auth/server";
import { privateHeaders } from "@/lib/portfolio/api.mts";
import { getMainnetTradingRuntime } from "@/lib/transactions/mainnet-trading-runtime";
import { createJupiterQuoteLoader } from "@/lib/transactions/jupiter-quote.mts";
import { createQuoteMintReader } from "@/lib/transactions/quote-mints.mts";
import { createXStockQuoteHandler } from "@/lib/transactions/xstocks-quote.mts";
import { readDevelopmentMainnetConfiguration } from "@/lib/portfolio/development-mainnet.mts";

const handle = createXStockQuoteHandler({ verify: verifyIdentity, readMints: createQuoteMintReader() });
let handleCanary: typeof handle | undefined;
export async function GET(request: NextRequest) {
  await connection();
  const development = readDevelopmentMainnetConfiguration(process.env);
  const developmentRuntime = development.status === "ready"
    ? await getMainnetTradingRuntime("intake") : null;
  if (development.status !== "off" && !developmentRuntime) {
    return Response.json({ error: "unavailable" }, { status: 503, headers: privateHeaders });
  }
  if (!authenticationConfigured()) {
    return Response.json({ error: "authentication_unavailable" }, { status: 503, headers: privateHeaders });
  }
  const runtime = developmentRuntime ?? await getMainnetTradingRuntime("intake");
  if (runtime) {
    handleCanary ??= createXStockQuoteHandler({ verify: verifyIdentity, readMints: createQuoteMintReader(runtime.rpc),
      load: createJupiterQuoteLoader(runtime.quoteTransport) });
  }
  return (runtime ? handleCanary! : handle)(request, request.cookies.get("privy-token")?.value);
}
