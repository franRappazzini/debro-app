import { privateHeaders } from "../portfolio/api.mts";
import { CanaryReviewFailure, canaryReviewFailure } from "./canary-review-diagnostics.mts";
import { investmentAsset } from "./mainnet-canary.mts";
import { JupiterManagedTradingFailure } from "./jupiter-managed-trading.mts";
import { readSlippageSetting } from "./slippage-settings.mts";

type Runtime = {
  managedTrading: {
    prepareReview(
      token: string,
      wallet: string,
      asset: NonNullable<ReturnType<typeof investmentAsset>>,
      direction: "buy" | "sell",
      inputAtoms: string,
      key: string,
      signal?: AbortSignal,
      slippage?: ReturnType<typeof readSlippageSetting>,
    ): Promise<unknown>;
  };
};

export async function handleJupiterManagedReview(
  request: Request,
  token: string | undefined,
  load: () => Promise<Runtime | null> | null,
) {
  const json = (body: unknown, status: number) =>
    Response.json(body, { status, headers: privateHeaders });
  if (
    request.headers.get("sec-fetch-site") !== "same-origin" ||
    request.headers.get("content-type") !== "application/json"
  )
    return json({ error: "invalid_request" }, 400);
  if (!token) return json({ error: "unauthorized" }, 401);
  const length = Number(request.headers.get("content-length"));
  if (!Number.isSafeInteger(length) || length <= 0 || length > 1024)
    return json({ error: "invalid_request" }, 400);
  let body: Record<string, unknown>;
  try {
    const parsed: unknown = await request.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      return json({ error: "invalid_request" }, 400);
    body = parsed as Record<string, unknown>;
  } catch {
    return json({ error: "invalid_request" }, 400);
  }
  const { wallet, assetId, direction, inputAtoms, key } = body;
  const asset = typeof assetId === "string" ? investmentAsset(assetId) : undefined;
  if (
    typeof wallet !== "string" ||
    !asset ||
    (direction !== "buy" && direction !== "sell") ||
    typeof inputAtoms !== "string" ||
    !/^[1-9][0-9]{0,19}$/u.test(inputAtoms) ||
    typeof key !== "string" ||
    !/^[a-z0-9-]{1,64}$/u.test(key)
  )
    return json({ error: "invalid_request" }, 400);
  let slippage;
  try {
    slippage = readSlippageSetting(body.slippage);
  } catch {
    return json({ error: "invalid_request" }, 400);
  }
  let runtime: Runtime | null;
  try {
    runtime = await load();
  } catch {
    return json({ error: "unavailable" }, 503);
  }
  if (!runtime) return json({ error: "unavailable" }, 404);
  try {
    const review = await runtime.managedTrading.prepareReview(
      token,
      wallet,
      asset,
      direction,
      inputAtoms,
      key,
      request.signal,
      slippage,
    );
    return json(review, 200);
  } catch (error) {
    if (error instanceof JupiterManagedTradingFailure) {
      const { status, retryAfterMs } = error;
      return json(
        {
          error: status === 429 ? "rate_limited" : "order_unavailable",
          message: error.message,
          recovery: { newReviewKey: true, ...(retryAfterMs === undefined ? {} : { retryAfterMs }) },
        },
        status,
      );
    }
    if (error instanceof CanaryReviewFailure) {
      const diagnostic = canaryReviewFailure(error, "unexpected_review_failure");
      const limited =
        diagnostic.code === "jupiter_rate_limited" || diagnostic.code === "jupiter_local_admission";
      return json(
        { error: limited ? "rate_limited" : "order_unavailable", diagnostic },
        limited ? 429 : 422,
      );
    }
    const knownReasons = [
      "Stale mint evidence",
      "Invalid decimal amount",
      "Invalid timestamp",
      "unauthorized-wallet",
      "mainnet-trading-disabled",
      "jupiter-order-unavailable",
    ];

    const reason =
      error instanceof Error && knownReasons.includes(error.message)
        ? error.message
        : "unexpected-error";

    const code =
      error !== null &&
      typeof error === "object" &&
      "code" in error &&
      typeof error.code === "string" &&
      /^[0-9A-Z]{5}$/.test(error.code)
        ? error.code
        : undefined;

    console.error(
      JSON.stringify({
        event: "jupiter_managed_review_failed",
        reason,
        code,
      }),
    );

    return json(
      {
        error: "order_unavailable",
        message: "The order could not be prepared. Try Review again.",
      },
      503,
    );
  }
}
