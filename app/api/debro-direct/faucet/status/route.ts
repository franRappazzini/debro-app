import { NextResponse } from "next/server";
import { connection } from "next/server";
import { checkFaucetDatabaseHealth } from "@/lib/debro-direct/faucet/database-health.mts";
import { readFaucetConfig } from "@/lib/debro-direct/faucet/server-config.mts";
import { faucetStatus } from "@/lib/debro-direct/faucet/status.mts";

const noStore = { "Cache-Control": "no-store" };

/**
 * Public availability and fixed amounts (2 dSTOCK, 20 dUSDC and 0.05 SOL, all
 * supplied by `faucetStatus`); never returns secrets or endpoints.
 */
export async function GET() {
  await connection();
  const config = readFaucetConfig();
  const storageStatus = await checkFaucetDatabaseHealth(config.ok);
  const reason = config.ok
    ? (storageStatus === "ready" ? null : "claim-store-unavailable")
    : config.reason;
  return NextResponse.json(
    { ...faucetStatus(reason), storageStatus },
    { headers: noStore },
  );
}
