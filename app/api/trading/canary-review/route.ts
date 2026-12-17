import { type NextRequest } from "next/server";
import { handleJupiterManagedReview } from "@/lib/transactions/jupiter-managed-review-http.mts";
import { handleCanaryReview } from "@/lib/transactions/canary-review-http.mts";
import { getMainnetTradingRuntime } from "@/lib/transactions/mainnet-trading-runtime";

export function POST(request: NextRequest) {
  const token = request.cookies.get("privy-token")?.value;
  if (process.env.VERCEL_GIT_COMMIT_REF !== "development") {
    return handleJupiterManagedReview(request, token, () => getMainnetTradingRuntime("intake"));
  }
  return handleCanaryReview(request, token, async () => {
    const runtime = await getMainnetTradingRuntime("intake");
    return runtime && { ...runtime, externalReview: runtime.managedTrading.prepareReview };
  });
}
