import { NextResponse } from "next/server";
import { connection } from "next/server";
import { readFaucetConfig } from "@/lib/debro-direct/faucet/server-config.mts";
import { faucetStatus } from "@/lib/debro-direct/faucet/status.mts";

const noStore = { "Cache-Control": "no-store" };

/** Public availability and fixed amounts; never returns secrets or endpoints. */
export async function GET() {
  await connection();
  const config = readFaucetConfig();
  const reason = config.ok ? "distribution-not-activated" : config.reason;
  return NextResponse.json(faucetStatus(reason), { headers: noStore });
}
