import { requestToken } from "@/lib/auth/mobile.mts";
import type { NextRequest } from "next/server";
import { connection } from "next/server";
import { verifyIdentity } from "@/lib/auth/server";
import { getCanaryRuntime } from "@/lib/transactions/canary-runtime";
import { createInvestmentHistoryHandler } from "@/lib/transactions/investment-history-http.mts";

const handle = createInvestmentHistoryHandler({
  verify: verifyIdentity,
  runtime: async () => getCanaryRuntime(),
  enabled: () => process.env.NEXT_PUBLIC_DEBRO_CANARY === "true" &&
    process.env.DEBRO_CANARY_AUDIT_ACCESS === "protected-owner-only",
});

export async function GET(request: NextRequest) {
  await connection();
  return handle(request, requestToken(request, request.cookies.get("privy-token")?.value));
}
