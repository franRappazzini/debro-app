import { type NextRequest } from "next/server";
import { handleCanaryPlan } from "@/lib/transactions/canary-plan-http.mts";
import { getMainnetTradingRuntime } from "@/lib/transactions/mainnet-trading-runtime";

export function POST(request: NextRequest) {
  return handleCanaryPlan(request, request.cookies.get("privy-token")?.value, () => getMainnetTradingRuntime("intake"));
}
