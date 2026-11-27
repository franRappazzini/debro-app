import { NextRequest, NextResponse } from "next/server";
import { executeFaucetRequest } from "@/lib/debro-direct/faucet/reservation-server.mts";
import type { ClaimResultCode } from "@/lib/debro-direct/faucet/service.mts";

const noStore = { "Cache-Control": "no-store" };

function statusFor(code: ClaimResultCode): number {
  switch (code) {
    case "unauthenticated": return 401;
    case "unauthorized-wallet": return 403;
    case "idempotency-key-conflict":
    case "claim-pending": return 409;
    case "cooldown":
    case "wallet-limit":
    case "user-limit": return 429;
    case "invalid-wallet":
    case "invalid-request": return 400;
    default: return 503;
  }
}

export async function POST(request: NextRequest) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "invalid-request" }, { status: 400, headers: noStore });
  }
  const payload = body as { wallet?: unknown; mode?: unknown } | null;
  const mode = payload?.mode ?? "claim";
  if (mode !== "status" && mode !== "claim" && mode !== "resume") {
    return NextResponse.json({ error: "invalid-request" }, { status: 400, headers: noStore });
  }
  // An explicit bearer is required because this endpoint can reserve and pay.
  const token = /^Bearer ([^\s]+)$/u.exec(request.headers.get("authorization") ?? "")?.[1];
  const result = await executeFaucetRequest({
    mode,
    token,
    wallet: payload?.wallet,
    idempotencyKey: request.headers.get("idempotency-key") ?? undefined,
  });
  if (!result.ok) {
    return NextResponse.json({ error: result.code }, { status: statusFor(result.code), headers: noStore });
  }
  const status = result.state === "pending" || result.state === "reserved" ? 202 : 200;
  // Closed, non-sensitive code only: never an error, wallet, idempotency key or RPC detail.
  return NextResponse.json(
    { state: result.state, ...(result.diagnostic === undefined ? {} : { diagnostic: result.diagnostic }) },
    { status, headers: noStore },
  );
}
