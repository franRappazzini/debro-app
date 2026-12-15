import { connection } from "next/server";
import { getCanaryRuntime } from "@/lib/transactions/canary-runtime";
import { readCanaryConfiguration } from "@/lib/transactions/mainnet-canary.mts";
import { privateHeaders } from "@/lib/portfolio/api.mts";


export async function GET() {
  await connection();
  const respond = (state: string, status: number) =>
    Response.json({ state }, { status, headers: privateHeaders });
  if (process.env.DEBRO_MOBILE_INTEGRATION !== "enabled") return respond("unavailable", 404);
  try {
    const config = readCanaryConfiguration(process.env);
    if (!config || config.tradingEnabled) return respond("readiness-requires-disabled-trading", 503);
    // The runtime verifies Solana genesis, ledger enrollment and schema before use.
    const runtime = await getCanaryRuntime();
    return runtime ? respond("ledger-compatible", 200) : respond("unavailable", 503);
  } catch {
    return respond("configuration-or-ledger-check-failed", 503);
  }
}
