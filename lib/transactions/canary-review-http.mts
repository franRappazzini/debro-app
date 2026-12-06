import type { Address } from "@solana/kit";
import { createRequestLimit, privateHeaders } from "../portfolio/api.mts";
import { CanaryReviewFailure, canaryReviewFailure, type CanaryReviewAttempt, type CanaryReviewDiagnostic } from "./canary-review-diagnostics.mts";
import { canaryAsset, type createCanaryReader } from "./mainnet-canary.mts";
import type { openCanaryStorage } from "./canary-storage.mts";
import { readSlippageSetting, sameSlippageSetting, type SlippageSetting } from "./slippage-settings.mts";

const allow = createRequestLimit();

type ReviewRuntime = {
  config: { wallet: Address; capabilities: { orders: boolean } };
  reader: Pick<ReturnType<typeof createCanaryReader>, "authorize" | "prepareOrder">;
  storage: Pick<Awaited<ReturnType<typeof openCanaryStorage>>, "getReviewByRequest" | "saveReview">;
  investment: { canConfirm: () => boolean; prepareReview?: ReturnType<typeof import("./canary-investment.mts").createCanaryInvestment>["prepareReview"] };
};

export async function handleCanaryReview(
  request: Request, token: string | undefined, load: () => Promise<ReviewRuntime | null> | null,
) {
  const json = (body: unknown, status: number) => Response.json(body, { status, headers: privateHeaders });
  const failure = (error: string, status: number, diagnostic: CanaryReviewDiagnostic, ownerVerified = false,
    recovery?: { retryAfterMs: number; newReviewKey?: true }, attempts?: readonly unknown[]) => {
    console.warn(JSON.stringify({ event: "canary_review_failed", ...diagnostic }));
    return json(ownerVerified ? { error, diagnostic, recovery, ...(attempts?.length ? { attempts } : {}) } : { error }, status);
  };
  let runtime;
  try {
    runtime = await load();
  } catch {
    return failure("unavailable", 503, { code: "runtime_unavailable" });
  }
  if (!runtime?.config.capabilities.orders) return json({ error: "unavailable" }, 404);
  // This read-only operation can make an upstream request. Use same-origin
  // browser authorization and reject cross-origin form or script requests.
  if (request.headers.get("sec-fetch-site") !== "same-origin" ||
      request.headers.get("content-type") !== "application/json") return json({ error: "invalid_request" }, 400);
  if (!token) return failure("unauthorized", 401, { code: "authentication_required" });
  const length = Number(request.headers.get("content-length"));
  if (!Number.isSafeInteger(length) || length <= 0 || length > 1024) return json({ error: "invalid_request" }, 400);
  let body;
  try { body = await request.json(); } catch { return json({ error: "invalid_request" }, 400); }
  const { wallet, assetId, direction, inputAtoms, key } = body ?? {};
  if (typeof wallet !== "string" || assetId !== canaryAsset.assetId || (direction !== "buy" && direction !== "sell") ||
      typeof inputAtoms !== "string" || !/^[1-9][0-9]{0,19}$/u.test(inputAtoms) ||
      typeof key !== "string" || !/^[a-z0-9-]{1,64}$/u.test(key)) return json({ error: "invalid_request" }, 400);
  let slippage: SlippageSetting;
  try { slippage = readSlippageSetting(body.slippage); } catch { return json({ error: "invalid_request" }, 400); }
  let identity;
  try {
    identity = await runtime.reader.authorize(token, wallet);
  } catch (error) {
    return failure("unauthorized", 401, canaryReviewFailure(error, "authentication_failed"));
  }
  if (!allow(identity.userId)) return failure("rate_limited", 429, { code: "review_rate_limited" }, true);
  const owner = { userId: identity.userId, sessionId: identity.sessionId, wallet: runtime.config.wallet };
  const orderFailure = (diagnostic: CanaryReviewDiagnostic, retryAt?: number, attempts?: readonly unknown[]) => {
    const unauthorized = diagnostic.code === "authentication_failed" || diagnostic.code === "session_expired" ||
      diagnostic.code === "session_changed" || diagnostic.code === "wallet_not_associated" ||
      diagnostic.code === "wallet_association_unavailable" || diagnostic.code === "wallet_selection_mismatch";
    const recovery = diagnostic.code === "review_expired" ? { retryAfterMs: 100, newReviewKey: true as const } :
      diagnostic.code === "order_expired" ? { retryAfterMs: 250 } :
      retryAt !== undefined ? { retryAfterMs: Math.max(100, retryAt - Date.now()) } : undefined;
    const limited = diagnostic.code === "jupiter_rate_limited";
    return failure(unauthorized ? "unauthorized" : limited ? "rate_limited" : "order_unavailable",
      unauthorized ? 401 : limited ? 429 : 422, diagnostic, !unauthorized, recovery, attempts);
  };
  let review;
  try {
    review = await runtime.storage.getReviewByRequest(owner, key);
  } catch (error) {
    return orderFailure(canaryReviewFailure(error, "db_review_lookup"));
  }
  let attempts: readonly CanaryReviewAttempt[] | undefined;
  if (!review) {
    let order;
    try {
      request.signal.throwIfAborted();
      order = runtime.investment.prepareReview
        ? await runtime.investment.prepareReview(token, wallet, direction, inputAtoms, request.signal, slippage)
        : await runtime.reader.prepareOrder(token, wallet, direction, inputAtoms, request.signal);
      request.signal.throwIfAborted();
    } catch (error) {
      return orderFailure(canaryReviewFailure(error, "unexpected_review_failure"),
        error instanceof CanaryReviewFailure ? error.retryAt : undefined,
        error instanceof CanaryReviewFailure ? error.attempts : undefined);
    }
    if (order.evidence.sessionId !== owner.sessionId) return orderFailure({ code: "session_changed" });
    // Attempt history is presentation-only: it is returned for this fresh
    // review and is never stored, committed or used to authorize anything.
    attempts = "attempts" in order ? order.attempts : undefined;
    try {
      review = await runtime.storage.saveReview(order, key, slippage);
    } catch (error) {
      const diagnostic = canaryReviewFailure(error, "db_review_save");
      try {
        // A concurrent request might have committed this key during inspection.
        review = await runtime.storage.getReviewByRequest(owner, key);
        attempts = undefined;
      } catch (recoveryError) {
        return orderFailure(canaryReviewFailure(recoveryError, "db_review_recovery"));
      }
      if (!review) return orderFailure(diagnostic);
    }
  }
  if (review.terms.direction !== direction || (review.requestInputAtoms ?? review.terms.inputAtoms) !== inputAtoms ||
      !sameSlippageSetting(review.slippage, slippage)) {
    return orderFailure({ code: "review_terms_mismatch" });
  }
  const presentedAt = Date.now();
  if (presentedAt >= review.terms.expiresAt) return orderFailure({ code: "review_expired" });
  return json({ ...review, presentedAt, canConfirm: runtime.investment.canConfirm(),
    ...(attempts?.length ? { attempts } : {}) }, 200);
}
