import { NextRequest, NextResponse } from "next/server";
import { isValidSolanaAddress } from "@/lib/debro-direct/address.mts";
import { integrationErrorCode, readDevnetSnapshot } from "@/lib/debro-direct/read.mts";

const noStore = { "Cache-Control": "no-store" };

/** Read-only Devnet snapshot. Public chain data only; no wallet secret is used. */
export async function GET(request: NextRequest) {
  const wallet = request.nextUrl.searchParams.get("wallet");
  if (wallet && !isValidSolanaAddress(wallet)) {
    return NextResponse.json({ error: "invalid_wallet" }, { status: 400, headers: noStore });
  }
  try {
    const snapshot = await readDevnetSnapshot(wallet ?? undefined);
    return NextResponse.json(snapshot, { headers: noStore });
  } catch (error) {
    return NextResponse.json(
      { error: "devnet_read_failed", code: integrationErrorCode(error) },
      { status: 502, headers: noStore },
    );
  }
}
