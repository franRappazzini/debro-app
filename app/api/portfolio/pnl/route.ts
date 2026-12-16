import { NextRequest, connection } from "next/server";
import { verifyIdentity } from "@/lib/auth/server";
import { getCanaryRuntime } from "@/lib/transactions/canary-runtime";
import { createWalletPnlHandler } from "@/lib/portfolio/pnl-api.mts";

const handle = createWalletPnlHandler({
  verify: verifyIdentity,
  runtime: async () => getCanaryRuntime(),
  enabled: () => process.env.NEXT_PUBLIC_DEBRO_CANARY === "true",
  read: async wallet => {
    const runtime = await getCanaryRuntime();
    if (!runtime) throw new Error("canary-runtime-unavailable");
    return runtime.readPnl(wallet);
  },
});

export async function GET(request: NextRequest) {
  await connection();
  return handle(request, request.cookies.get("privy-token")?.value);
}
