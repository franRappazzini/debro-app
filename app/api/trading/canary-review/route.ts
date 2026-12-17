import { type NextRequest } from "next/server";
import { handleJupiterManagedReview } from "@/lib/transactions/jupiter-managed-review-http.mts";
import { getMainnetTradingRuntime } from "@/lib/transactions/mainnet-trading-runtime";

export function POST(request: NextRequest) {
  return handleJupiterManagedReview(request, request.cookies.get("privy-token")?.value, () => getMainnetTradingRuntime("intake"));
}
