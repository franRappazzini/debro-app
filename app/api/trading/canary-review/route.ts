import { type NextRequest } from "next/server";
import { handleCanaryReview } from "@/lib/transactions/canary-review-http.mts";
import { getCanaryRuntime } from "@/lib/transactions/canary-runtime";

export function POST(request: NextRequest) {
  return handleCanaryReview(request, request.cookies.get("privy-token")?.value, getCanaryRuntime);
}
