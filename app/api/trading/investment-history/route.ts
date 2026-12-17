import type { NextRequest } from "next/server";
import { connection } from "next/server";
import { verifyIdentity } from "@/lib/auth/server";
import { developmentTradingMode, getMainnetTradingRuntime } from "@/lib/transactions/mainnet-trading-runtime";
import { createInvestmentHistoryHandler } from "@/lib/transactions/investment-history-http.mts";

const handle = createInvestmentHistoryHandler({
  verify: verifyIdentity,
  runtime: async () => getMainnetTradingRuntime("recovery"),
  enabled: () => developmentTradingMode() !== null || (process.env.NEXT_PUBLIC_DEBRO_CANARY === "true" &&
    process.env.DEBRO_CANARY_AUDIT_ACCESS === "protected-owner-only"),
});

export async function GET(request: NextRequest) {
  await connection();
  return handle(request, request.cookies.get("privy-token")?.value);
}
