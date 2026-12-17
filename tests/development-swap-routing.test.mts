import assert from "node:assert/strict";
import test from "node:test";
import { handleCanaryReview } from "../lib/transactions/canary-review-http.mts";

type Runtime = NonNullable<Awaited<ReturnType<Parameters<typeof handleCanaryReview>[2]>>>;
const wallet = "11111111111111111111111111111111";
const body = JSON.stringify({ wallet, assetId: "aaplx", direction: "buy", inputAtoms: "10001", key: "fixture" });

function request(origin = "https://preview.invalid") {
  return new Request("https://preview.invalid/api/trading/canary-review", {
    method: "POST", body, headers: {
      "content-type": "application/json", "content-length": String(Buffer.byteLength(body)), "sec-fetch-site": "same-origin", origin,
    },
  });
}

test("Development review selects the wallet path from the verified association", async () => {
  const observed: unknown[] = [];
  let kind: "embedded" | "external" | null = "external";
  const runtime = {
    reader: { async authorize(token: string, selected: string) {
      if (token !== "dev-cookie" || selected !== wallet) throw new Error("invalid-fixture-identity");
      return { userId: "development-user", sessionId: "development-session", selectedWallet: selected, walletKind: kind };
    } },
    investment: { canConfirm: () => true },
    storage: { async getReviewByRequest(owner: unknown, key: string) {
      observed.push({ path: "consent-journal", owner, key });
      return { messageCommitment: "message-commitment", terms: { assetId: "aaplx", direction: "buy", inputAtoms: "10001", expiresAt: Date.now() + 10_000 },
        slippage: { mode: "auto" } };
    } },
    async externalReview(_token: string, _wallet: string, _asset: object, direction: string, atoms: string) {
      observed.push({ path: "external-build", direction, atoms });
      return { managed: true };
    },
  } as unknown as Runtime;
  const load = async () => runtime;

  assert.equal((await handleCanaryReview(request(), "dev-cookie", load)).status, 200);
  assert.deepEqual(observed.at(-1), { path: "external-build", direction: "buy", atoms: "10001" });
  kind = "embedded";
  const embedded = await handleCanaryReview(request(), "dev-cookie", load);
  assert.equal(embedded.status, 200);
  const consent = await embedded.json();
  assert.equal(consent.approvalRequired, true);
  assert.equal(consent.messageCommitment, "message-commitment");
  assert.deepEqual(observed.at(-1), { path: "consent-journal",
    owner: { userId: "development-user", sessionId: "development-session", wallet }, key: "fixture" });
  kind = null;
  assert.equal((await handleCanaryReview(request(), "dev-cookie", load)).status, 401);
  assert.equal((await handleCanaryReview(request(), "wrong-privy-app", load)).status, 401);
  assert.equal((await handleCanaryReview(request("https://other.invalid"), "dev-cookie", load)).status, 400);
  assert.equal((await handleCanaryReview(request(), "dev-cookie", async () => null)).status, 404);
  assert.equal(observed.length, 2);
});
