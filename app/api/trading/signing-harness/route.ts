import { type NextRequest } from "next/server";
import { createRequestLimit, privateHeaders } from "@/lib/portfolio/api.mts";
import { getCanaryRuntime } from "@/lib/transactions/canary-runtime";
import { createCompatibilityPacket, isCompatibilityProfile, verifyCompatibilityPacket } from "@/lib/transactions/privy-compatibility.mts";

const allow = createRequestLimit();

export async function POST(request: NextRequest) {
  const json = (body: unknown, status: number) => Response.json(body, { status, headers: privateHeaders });
  try {
    const runtime = await getCanaryRuntime();
    if (!runtime?.config.capabilities.harness) return json({ error: "unavailable" }, 404);
    const authorization = /^Bearer ([^\s]+)$/u.exec(request.headers.get("authorization") ?? "");
    if (!authorization) return json({ error: "unauthorized" }, 401);
    const length = Number(request.headers.get("content-length"));
    if (!Number.isSafeInteger(length) || length <= 0 || length > 5000) return json({ error: "invalid_request" }, 400);
    const body = await request.json().catch(() => null);
    if (!body || typeof body.wallet !== "string") return json({ error: "invalid_request" }, 400);
    const identity = await runtime.reader.authorize(authorization[1], body.wallet).catch(() => null);
    if (!identity) return json({ error: "unauthorized" }, 401);
    if (!allow(identity.userId)) return json({ error: "rate_limited" }, 429);
    const secret = runtime.config.appSecret;
    if (body.action === "prepare" && isCompatibilityProfile(body.profile)) {
      const packet = await createCompatibilityPacket(secret, identity, body.wallet, body.profile, Date.now());
      return json(packet, 200);
    }
    if (body.action === "verify") {
      try {
        await verifyCompatibilityPacket(secret, identity, body.wallet, body, Date.now());
      } catch {
        return json({ error: "verification_failed" }, 422);
      }
      return json({ verified: true }, 200);
    }
    return json({ error: "invalid_request" }, 400);
  } catch {
    return json({ error: "harness_unavailable" }, 503);
  }
}
