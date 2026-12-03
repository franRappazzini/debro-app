import { type NextRequest } from "next/server";
import { createRequestLimit, privateHeaders } from "@/lib/portfolio/api.mts";
import { getCanaryRuntime } from "@/lib/transactions/canary-runtime";
import { canaryAsset } from "@/lib/transactions/mainnet-canary.mts";

const allow = createRequestLimit();

export async function POST(request: NextRequest) {
  const json = (body: unknown, status: number) => Response.json(body, { status, headers: privateHeaders });
  const runtime = await getCanaryRuntime();
  if (!runtime?.config.capabilities.orders) return json({ error: "unavailable" }, 404);
  // This read-only operation can make an upstream request. Use same-origin
  // browser authorization and reject cross-origin form or script requests.
  if (request.headers.get("sec-fetch-site") !== "same-origin" ||
      request.headers.get("content-type") !== "application/json") return json({ error: "invalid_request" }, 400);
  const token = request.cookies.get("privy-token")?.value;
  if (!token) return json({ error: "unauthorized" }, 401);
  const length = Number(request.headers.get("content-length"));
  if (!Number.isSafeInteger(length) || length <= 0 || length > 1024) return json({ error: "invalid_request" }, 400);
  let body;
  try { body = await request.json(); } catch { return json({ error: "invalid_request" }, 400); }
  const { wallet, assetId, direction, inputAtoms, key } = body ?? {};
  if (typeof wallet !== "string" || assetId !== canaryAsset.assetId || (direction !== "buy" && direction !== "sell") ||
      typeof inputAtoms !== "string" || !/^[1-9][0-9]{0,19}$/u.test(inputAtoms) ||
      typeof key !== "string" || !/^[a-z0-9-]{1,64}$/u.test(key)) return json({ error: "invalid_request" }, 400);
  const identity = await runtime.reader.authorize(token, wallet).catch(() => null);
  if (!identity) return json({ error: "unauthorized" }, 401);
  if (!allow(identity.userId)) return json({ error: "rate_limited" }, 429);
  const owner = { userId: identity.userId, sessionId: identity.sessionId, wallet: runtime.config.wallet };
  try {
    let review = await runtime.storage.getReviewByRequest(owner, key);
    if (!review) {
      const order = await runtime.reader.prepareOrder(token, wallet, direction, inputAtoms);
      if (order.evidence.sessionId !== owner.sessionId) return json({ error: "unauthorized" }, 401);
      try {
        review = await runtime.storage.saveReview(order, key);
      } catch {
        // A concurrent request might have committed this key during inspection.
        review = await runtime.storage.getReviewByRequest(owner, key);
      }
    }
    if (!review || review.terms.direction !== direction || review.terms.inputAtoms !== inputAtoms) {
      return json({ error: "order_unavailable" }, 422);
    }
    return json({ ...review, presentedAt: Date.now(), canConfirm: runtime.investment.canConfirm() }, 200);
  } catch {
    return json({ error: "order_unavailable" }, 422);
  }
}
