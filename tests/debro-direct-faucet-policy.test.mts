import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_CLAIM_POLICY, createTestClaimStore, evaluateClaim,
  type ClaimRecord, type ClaimRequest,
} from "../lib/debro-direct/faucet/policy.mts";
import {
  atomsToDisplay, FAUCET_DECIMALS, FAUCET_TOKENS, FORBIDDEN_MINT_AUTHORITY,
  FORBIDDEN_UPGRADE_AUTHORITY, isAllowedDistributor,
} from "../lib/debro-direct/faucet/amounts.mts";

const wallet = "F32MTtH3AUvN3tkC4ubCFqzzNiYUbp2vw2ZdWmJ8RRVf";
const other = "976z3xF7CaYHm5ayY1sPSVDKH8RS48jAji12sGdeq3e8";
const now = 1_800_000_000_000;
const request = (over: Partial<ClaimRequest> = {}): ClaimRequest => ({
  wallet, userId: "did:privy:synthetic-a", idempotencyKey: "claim-key-abcdef123456", now, ...over,
});
const record = (over: Partial<ClaimRecord> = {}): ClaimRecord => ({
  idempotencyKey: "old-key-abcdef123456", wallet, userId: "did:privy:synthetic-a",
  createdAt: now - 1000, status: "confirmed", signature: "sig", ...over,
});

test("fixed integer amounts and verified six-decimal precision", () => {
  assert.equal(FAUCET_DECIMALS, 6);
  assert.deepEqual(FAUCET_TOKENS.map((token) => [token.symbol, token.perClaimAtoms, atomsToDisplay(token.perClaimAtoms)]), [
    ["dSTOCK", BigInt(2_000_000), "2"],
    ["dUSDC", BigInt(20_000_000), "20"],
  ]);
  assert.equal(FAUCET_TOKENS[0]!.mint, "6mgRpCZpjBCdRYuuqDCNgbm9MoUS6h9iY7Tw3n8tw5Tb");
  assert.equal(FAUCET_TOKENS[1]!.mint, "GiuSvgAHzSYgP7HVFSpqYcCbCDkChLs9d3KMi4pbkWe2");
  assert.equal(isAllowedDistributor(FORBIDDEN_MINT_AUTHORITY), false);
  assert.equal(isAllowedDistributor(FORBIDDEN_UPGRADE_AUTHORITY), false);
  assert.equal(isAllowedDistributor(wallet), true);
});

test("cooldown, daily wallet/user caps and global budget all fail closed", () => {
  assert.equal(evaluateClaim(request(), [], DEFAULT_CLAIM_POLICY).kind, "allow");
  assert.deepEqual(evaluateClaim(request(), [record()], DEFAULT_CLAIM_POLICY), { kind: "deny", reason: "cooldown" });
  assert.deepEqual(evaluateClaim(request({ now: now + 3_600_000 }), [record()], DEFAULT_CLAIM_POLICY),
    { kind: "deny", reason: "cooldown" });
  const yesterday = record({ createdAt: now - 25 * 3_600_000 });
  assert.equal(evaluateClaim(request(), [yesterday], DEFAULT_CLAIM_POLICY).kind, "allow");

  const noCooldown = { ...DEFAULT_CLAIM_POLICY, cooldownMs: 60_000 };
  const twoForWallet = [record({ idempotencyKey: "a-key-abcdef123456", createdAt: now - 3_600_000 }),
    record({ idempotencyKey: "b-key-abcdef123456", createdAt: now - 3_600_000 })];
  assert.deepEqual(evaluateClaim(request(), twoForWallet, noCooldown), { kind: "deny", reason: "wallet-limit" });
  const threeForUser = [..."abc"].map((letter) => record({ idempotencyKey: `${letter}-key-abcdef123456`, wallet: other, createdAt: now - 3_600_000 }));
  assert.deepEqual(evaluateClaim(request(), threeForUser, noCooldown), { kind: "deny", reason: "user-limit" });
  const budget = Array.from({ length: DEFAULT_CLAIM_POLICY.globalMaxClaims }, (_, index) =>
    record({ idempotencyKey: `g${index}-key-abcdef123456`, wallet: other, createdAt: now - 25 * 3_600_000 }));
  assert.deepEqual(evaluateClaim(request(), budget, DEFAULT_CLAIM_POLICY), { kind: "deny", reason: "global-budget" });
});

test("replay and concurrent requests with one key cannot create a second payout", async () => {
  const store = createTestClaimStore();
  const claim = request();
  const first = await store.insertIfAbsent({
    idempotencyKey: claim.idempotencyKey, wallet: claim.wallet, userId: claim.userId,
    createdAt: claim.now, status: "pending", signature: null,
  });
  assert.ok(first);
  const duplicate = await store.insertIfAbsent({ ...first!, createdAt: first!.createdAt + 1 });
  assert.equal(duplicate, null, "atomic store refuses a duplicate key");
  const replay = evaluateClaim(claim, await store.list(), DEFAULT_CLAIM_POLICY);
  assert.equal(replay.kind, "replay");
  assert.equal((await store.list()).length, 1);

  const parallel = await Promise.all(Array.from({ length: 5 }, () => store.insertIfAbsent({
    idempotencyKey: "parallel-key-abcdef12345", wallet, userId: claim.userId,
    createdAt: now, status: "pending", signature: null,
  })));
  assert.equal(parallel.filter(Boolean).length, 1);
  assert.equal((await store.list()).length, 2);
});

test("malformed requests and key reuse by another user are rejected", () => {
  assert.deepEqual(evaluateClaim(request({ idempotencyKey: "short" }), [], DEFAULT_CLAIM_POLICY),
    { kind: "deny", reason: "invalid-request" });
  assert.deepEqual(evaluateClaim(request({ wallet: "" }), [], DEFAULT_CLAIM_POLICY),
    { kind: "deny", reason: "invalid-request" });
  assert.deepEqual(evaluateClaim(request(), [record({ idempotencyKey: request().idempotencyKey, userId: "another" })], DEFAULT_CLAIM_POLICY),
    { kind: "deny", reason: "idempotency-key-conflict" });
});
