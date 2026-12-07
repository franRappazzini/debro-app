import { type NextRequest } from "next/server";
import { privateHeaders } from "@/lib/portfolio/api.mts";
import { createCanaryOperationLimit } from "@/lib/transactions/canary-operation-limit.mts";
import { CanaryReviewFailure } from "@/lib/transactions/canary-review-diagnostics.mts";
import { getCanaryRuntime } from "@/lib/transactions/canary-runtime";

import { investmentAsset } from "@/lib/transactions/mainnet-canary.mts";

const allow = createCanaryOperationLimit();

export async function POST(request: NextRequest) {
  const json = (body: unknown, status: number) => Response.json(body, { status, headers: privateHeaders });
  const runtime = await getCanaryRuntime();
  if (!runtime) return json({ error: "unavailable" }, 404);
  if (request.headers.get("sec-fetch-site") !== "same-origin" ||
      request.headers.get("content-type") !== "application/json") return json({ error: "invalid_request" }, 400);
  const token = request.cookies.get("privy-token")?.value;
  if (!token) return json({ error: "unauthorized" }, 401);
  const length = Number(request.headers.get("content-length"));
  if (!Number.isSafeInteger(length) || length <= 0 || length > 3000) return json({ error: "invalid_request" }, 400);
  let body;
  try { body = await request.json(); } catch { return json({ error: "invalid_request" }, 400); }
  const { action, wallet, assetId, operationId, commitment, signedTransaction } = body ?? {};
  if (typeof wallet !== "string" || (action !== "current" &&
      (typeof operationId !== "string" || !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/u.test(operationId)))) {
    return json({ error: "invalid_request" }, 400);
  }
  const identity = await runtime.reader.authorize(token, wallet).catch(() => null);
  if (!identity) return json({ error: "unauthorized" }, 401);
  if (!allow(identity.userId, action)) return json({ error: "rate_limited" }, 429);
  try {
    if (action === "approve" && typeof commitment === "string" && /^[a-f\d]{64}$/u.test(commitment)) {
      return json(await runtime.investment.approve(token, wallet, operationId, commitment, identity), 200);
    }
    if (action === "sign") return json(await runtime.investment.startSigning(token, wallet, operationId, identity), 200);
    if (action === "submit" && typeof signedTransaction === "string") {
      return json(await runtime.investment.submit(token, wallet, operationId, signedTransaction, identity), 200);
    }
    if (action === "current") {
      if (typeof assetId !== "string" || !investmentAsset(assetId)) return json({ error: "invalid_request" }, 400);
      const id = await runtime.storage.unresolved({ userId: identity.userId, wallet }, assetId);
      return json(id ? { operationId: id, ...await runtime.investment.reconcile(token, wallet, id, identity) } : { operationId: null }, 200);
    }
    if (action === "decline") return json(await runtime.investment.cancelInvestment(token, wallet, operationId, identity), 200);
    if (action === "status") return json(await runtime.investment.reconcile(token, wallet, operationId, identity), 200);
    return json({ error: "invalid_request" }, 400);
  } catch (error) {
    // Policy rejections keep their own exact observed and allowed values.
    return error instanceof CanaryReviewFailure
      ? json({ error: "order_unavailable", diagnostic: error.diagnostic }, 422)
      : json({ error: "order_unavailable" }, 422);
  }
}
