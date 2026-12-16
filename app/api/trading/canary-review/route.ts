import { type NextRequest } from "next/server";
import { handleJupiterManagedReview } from "@/lib/transactions/jupiter-managed-review-http.mts";
import { getCanaryRuntime } from "@/lib/transactions/canary-runtime";

export function POST(request: NextRequest) {
  return handleJupiterManagedReview(request, request.cookies.get("privy-token")?.value, getCanaryRuntime);
}
