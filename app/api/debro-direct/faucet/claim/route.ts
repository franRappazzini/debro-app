import { NextRequest, NextResponse } from "next/server";
import { verifyFaucetRecipient } from "@/lib/debro-direct/faucet/access.mts";
import { readFaucetConfig } from "@/lib/debro-direct/faucet/server-config.mts";
import { readFaucetInventory } from "@/lib/debro-direct/faucet/inventory.mts";
import { createDevnetRpc } from "@/lib/debro-direct/read.mts";
import { DEFAULT_CLAIM_POLICY } from "@/lib/debro-direct/faucet/policy.mts";
import { handleFaucetClaim, UNAVAILABLE_CODES, type ClaimResultCode } from "@/lib/debro-direct/faucet/service.mts";

const noStore = { "Cache-Control": "no-store" };

function statusFor(code: ClaimResultCode): number {
  if (UNAVAILABLE_CODES.has(code)) return 503;
  if (code === "unauthorized-wallet" || code === "invalid-wallet") return 403;
  return 400;
}

/**
 * Claim endpoint. Distribution is disabled in this milestone: the shared
 * pipeline stops at the activation gate before any key, send or confirmation.
 */
export async function POST(request: NextRequest) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    body = null;
  }
  const payload = body as { wallet?: unknown } | null;
  const config = readFaucetConfig();
  const authorization = request.headers.get("authorization");
  const token = authorization !== null
    ? (/^Bearer ([^\s]+)$/u.exec(authorization)?.[1])
    : request.cookies.get("privy-token")?.value;

  const result = await handleFaucetClaim({
    token,
    wallet: payload?.wallet,
    idempotencyKey: request.headers.get("idempotency-key") ?? undefined,
    now: Date.now(),
    config,
    // No durable claim store is provisioned; never substitute process memory.
    store: null,
    access: verifyFaucetRecipient,
    inventory: async (wallet) => {
      if (!config.ok) return { error: "unavailable" };
      try {
        return await readFaucetInventory(createDevnetRpc(), config.config.distributor, wallet);
      } catch {
        return { error: "rpc" };
      }
    },
    policy: DEFAULT_CLAIM_POLICY,
  });
  return NextResponse.json({ error: result.code }, { status: statusFor(result.code), headers: noStore });
}
