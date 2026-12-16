import { createRequestLimit, privateHeaders } from "../portfolio/api.mts";
import { u64 } from "./amounts.mts";
import { canaryReviewFailure } from "./canary-review-diagnostics.mts";
import { investmentAsset, type createCanaryReader } from "./mainnet-canary.mts";
import { readSlippageSetting, type SlippageSetting } from "./slippage-settings.mts";

const allow = createRequestLimit();
const authFailures = new Set(["authentication_failed", "session_expired", "session_changed",
  "wallet_not_associated", "wallet_association_unavailable", "wallet_selection_mismatch"]);

type PlanRuntime = { reader: Pick<ReturnType<typeof createCanaryReader>, "authorize" | "planTicket"> };

export async function handleCanaryPlan(
  request: Request, token: string | undefined, load: () => Promise<PlanRuntime | null> | null,
  now = Date.now,
) {
  const json = (body: unknown, status: number) => Response.json(body, { status, headers: privateHeaders });
  const url = new URL(request.url);
  const origin = request.headers.get("origin");
  const length = Number(request.headers.get("content-length"));
  if (request.method !== "POST" || url.search || (origin !== null && origin !== url.origin) ||
      request.headers.get("sec-fetch-site") !== "same-origin" ||
      request.headers.get("content-type") !== "application/json" || !Number.isSafeInteger(length) ||
      length <= 0 || length > 1024) return json({ error: "invalid_request" }, 400);
  if (!token) return json({ error: "unauthorized" }, 401);

  let wallet: string, inputAtoms: string, assetId: string, direction: "buy" | "sell", slippage: SlippageSetting;
  try {
    const body = await request.json();
    if (!body || typeof body !== "object" || Array.isArray(body) ||
        Object.keys(body).some(key => !["wallet", "assetId", "inputAtoms", "direction", "slippage"].includes(key)) ||
        typeof body.wallet !== "string" || body.wallet.length > 44 || typeof body.assetId !== "string" ||
        (body.direction !== "buy" && body.direction !== "sell") || !u64(body.inputAtoms)) {
      return json({ error: "invalid_request" }, 400);
    }
    slippage = readSlippageSetting(body.slippage);
    ({ wallet, inputAtoms, assetId, direction } = body);
  } catch {
    return json({ error: "invalid_request" }, 400);
  }
  const asset = investmentAsset(assetId);
  if (!asset) return json({ error: "invalid_request" }, 400);
  let runtime;
  try {
    runtime = await load();
  } catch {
    return json({ error: "unavailable" }, 503);
  }
  if (!runtime) return json({ error: "unavailable" }, 404);

  let identity;
  try {
    identity = await runtime.reader.authorize(token, wallet);
  } catch {
    return json({ error: "unauthorized" }, 401);
  }
  if (!allow(identity.userId)) return json({ error: "rate_limited" }, 429);
  try {
    const result = await runtime.reader.planTicket(token, wallet, asset, direction, inputAtoms, request.signal, slippage, identity);
    if (identity.expiresAt * 1000 <= now()) return json({ error: "unauthorized" }, 401);
    return json(result, 200);
  } catch (error) {
    const diagnostic = canaryReviewFailure(error, "unexpected_review_failure");
    if (authFailures.has(diagnostic.code) || identity.expiresAt * 1000 <= now()) return json({ error: "unauthorized" }, 401);
    console.warn(JSON.stringify({ event: "canary_plan_failed", ...diagnostic }));
    return json({ error: "plan_unavailable", diagnostic }, 422);
  }
}
