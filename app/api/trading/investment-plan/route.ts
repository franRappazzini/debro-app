import { type NextRequest } from "next/server";
import { handleCanaryPlan } from "@/lib/transactions/canary-plan-http.mts";
import { getCanaryRuntime } from "@/lib/transactions/canary-runtime";

export function POST(request: NextRequest) {
  return handleCanaryPlan(request, request.cookies.get("privy-token")?.value, getCanaryRuntime, Date.now, true);
}
