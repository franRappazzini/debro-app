import { NextRequest, NextResponse } from "next/server";
import { isValidSolanaAddress } from "@/lib/debro-direct/address.mts";
import { integrationErrorCode } from "@/lib/debro-direct/read.mts";
import { prepareUnsignedOperation } from "@/lib/debro-direct/prepare.mts";
import type { DirectOperation } from "@/lib/debro-direct/types.mts";

const noStore = { "Cache-Control": "no-store" };
const operations = new Set<DirectOperation>(["onboard", "demo-bid"]);

/**
 * Returns unsigned v0 wire bytes for a user-authorized wallet to sign later.
 * This route never signs, sends, simulates or confirms a transaction.
 */
export async function POST(request: NextRequest) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400, headers: noStore });
  }
  const payload = body as { wallet?: unknown; operation?: unknown } | null;
  const wallet = payload?.wallet;
  const operation = payload?.operation;
  if (!isValidSolanaAddress(wallet)) {
    return NextResponse.json({ error: "invalid_wallet" }, { status: 400, headers: noStore });
  }
  if (typeof operation !== "string" || !operations.has(operation as DirectOperation)) {
    return NextResponse.json({ error: "invalid_operation" }, { status: 400, headers: noStore });
  }
  try {
    const prepared = await prepareUnsignedOperation(operation as DirectOperation, wallet);
    return NextResponse.json(prepared, { headers: noStore });
  } catch (error) {
    return NextResponse.json(
      { error: "prepare_failed", code: integrationErrorCode(error) },
      { status: 400, headers: noStore },
    );
  }
}
