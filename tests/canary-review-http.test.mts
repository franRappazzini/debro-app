import assert from "node:assert/strict";
import { test } from "node:test";
import { address } from "@solana/kit";
import { CanaryReviewFailure } from "../lib/transactions/canary-review-diagnostics.mts";
import { handleCanaryReview } from "../lib/transactions/canary-review-http.mts";

test("review HTTP returns fixed diagnostics only after wallet authorization and logs no request or upstream details", async t => {
  const warn = t.mock.method(console, "warn", () => {});
  const privateDetail = "private-provider-text";
  const wallet = address("11111111111111111111111111111111");
  const body = JSON.stringify({ wallet, assetId: "aaplx", direction: "buy", inputAtoms: "10000000", key: "same-key" });
  let authorized = false;
  let storageError: Error | undefined;
  let storageReads = 0;
  let storedDirection: "buy" | "sell" | undefined;
  let storedSlippage: { mode: "auto" } | { mode: "custom"; bps: number } = { mode: "auto" };
  let prepareError = new CanaryReviewFailure("inspection_failed", { phase: "wire-decoding", reason: privateDetail, metadata: { signerCount: 2 } });
  const fixture: Awaited<ReturnType<Parameters<typeof handleCanaryReview>[2]>> = {
    reader: {
      async authorize(_token, selectedWallet) {
        if (!authorized) throw new CanaryReviewFailure("wallet_not_associated");
        return { userId: "test-owner", sessionId: "test-session", expiresAt: Number.MAX_SAFE_INTEGER, selectedWallet, walletKind: null };
      },
    },
    storage: {
      async getReviewByRequest() {
        storageReads++;
        if (storageError) throw storageError;
        if (storedDirection) {
          const expiresAt = Date.now() + 30_000;
          return { operationId: "test-review", commitment: "test-commitment", slippage: storedSlippage, authorizationRevision: undefined, terms: {
            direction: storedDirection, inputAtoms: "10000000", outputAtoms: "2800000", minimumOutputAtoms: "2800000",
            assetId: "aaplx", eligibleForExecution: false, expiresAt,
            display: { input: "10", output: "0.028", minimum: "0.028", orderPrice: "357", tradingRate: "0.0119",
              additionalFees: "0", totalSettlement: "10", expiresAt },
          } };
        }
        return null;
      },
      async saveReview() { assert.fail("A failed order cannot be persisted"); },
    },
    investment: { canConfirm: () => true, async prepareReview() { throw prepareError; } },
  };
  const send = (token?: string, origin = "same-origin") => handleCanaryReview(new Request("http://localhost/api/trading/canary-review", {
    method: "POST", headers: { "sec-fetch-site": origin, "content-type": "application/json", "content-length": String(body.length) }, body,
  }), token, async () => fixture);

  const crossOrigin = await send("test-token", "cross-site");
  assert.equal(crossOrigin.status, 400);
  const missing = await send();
  assert.equal(missing.status, 401);
  assert.deepEqual(await missing.json(), { error: "unauthorized" });
  const denied = await send("test-token");
  assert.equal(denied.status, 401);
  assert.deepEqual(await denied.json(), { error: "unauthorized" });
  assert.equal(storageReads, 0);

  authorized = true;
  const inspection = await send("test-token");
  assert.equal(inspection.status, 422);
  assert.match(inspection.headers.get("cache-control") ?? "", /private.*no-store/u);
  assert.deepEqual(await inspection.json(), { error: "order_unavailable", diagnostic: {
    code: "inspection_failed", phase: "wire-decoding", metadata: { signerCount: 2 },
  } });
  storageError = new Error(privateDetail);
  assert.deepEqual(await (await send("test-token")).json(), { error: "order_unavailable", diagnostic: { code: "db_review_lookup" } });
  storageError = undefined;
  storedDirection = "sell";
  assert.deepEqual(await (await send("test-token")).json(), { error: "order_unavailable", diagnostic: { code: "review_terms_mismatch" } });
  storedDirection = "buy";
  storedSlippage = { mode: "custom", bps: 500 };
  assert.deepEqual(await (await send("test-token")).json(), { error: "order_unavailable", diagnostic: { code: "review_terms_mismatch" } });
  storedSlippage = { mode: "auto" };
  const retry = await send("test-token");
  assert.equal(retry.status, 200);
  const review = await retry.json();
  assert.equal(review.operationId, "test-review");
  assert.equal(review.terms.eligibleForExecution, false);
  assert.equal(review.canConfirm, true);
  const events = warn.mock.calls.map(call => call.arguments[0] as string);
  assert.deepEqual(events.map(message => JSON.parse(message).code),
    ["authentication_required", "wallet_not_associated", "inspection_failed", "db_review_lookup", "review_terms_mismatch",
      "review_terms_mismatch"]);
  assert.doesNotMatch(events.join(" "), /private-provider-text|test-token|test-session|same-key/u);
  assert.ok(events.every(event => !event.includes(wallet)));

  storedDirection = undefined;
  const retryAt = Date.now() + 5000;
  prepareError = new CanaryReviewFailure("jupiter_rate_limited", { metadata: { httpStatus: 429 } }, retryAt);
  const limited = await send("test-token");
  assert.equal(limited.status, 429);
  const { recovery } = await limited.json();
  assert.ok(recovery.retryAfterMs <= 5000 && recovery.retryAfterMs > 0);
  prepareError = new CanaryReviewFailure("jupiter_http_rejection", { metadata: { httpStatus: 400 } });
  assert.equal((await (await send("test-token")).json()).recovery, undefined);
  storageError = new CanaryReviewFailure("review_expired");
  assert.deepEqual((await (await send("test-token")).json()).recovery, { retryAfterMs: 100, newReviewKey: true });
});

test("review preparation bounds concurrent work and releases slots", async () => {
  const wallet = address("11111111111111111111111111111111");
  const body = JSON.stringify({ wallet, assetId: "aaplx", direction: "buy", inputAtoms: "1", key: "concurrent" });
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let entered = 0;
  const fixture: Awaited<ReturnType<Parameters<typeof handleCanaryReview>[2]>> = {
    reader: { async authorize(token, selectedWallet) { return { userId: token, sessionId: "session", expiresAt: Number.MAX_SAFE_INTEGER, selectedWallet, walletKind: null }; } },
    storage: { async getReviewByRequest() { entered++; await gate; throw new Error("fixture"); }, async saveReview() { assert.fail(); } },
    investment: { canConfirm: () => true, async prepareReview() { assert.fail(); } },
  };
  const send = (token = "fixture") => handleCanaryReview(new Request("http://localhost/api/trading/canary-review", { method: "POST", body,
    headers: { "sec-fetch-site": "same-origin", "content-type": "application/json", "content-length": String(body.length) } }), token, async () => fixture);
  const first = send(), second = send();
  while (entered < 2) await new Promise(resolve => setImmediate(resolve));
  const third = await send();
  assert.equal(third.status, 503);
  assert.equal((await third.json()).diagnostic.code, "review_busy");
  const other = send("different-user");
  while (entered < 3) await new Promise(resolve => setImmediate(resolve));
  release();
  await Promise.all([first, second, other]);
  assert.equal((await send()).status, 422);
});
