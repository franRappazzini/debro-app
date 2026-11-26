import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { authorizeRecipient } from "../lib/debro-direct/faucet/access-rules.mts";
import type {
  DurableClaimStore, PayoutAttempt, PreparedPayout,
} from "../lib/debro-direct/faucet/durable-store-core.mts";
import { DEFAULT_CLAIM_POLICY, type ClaimRecord } from "../lib/debro-direct/faucet/policy.mts";
import { handleFaucetClaim, type ClaimInput } from "../lib/debro-direct/faucet/service.mts";

const wallet = "F32MTtH3AUvN3tkC4ubCFqzzNiYUbp2vw2ZdWmJ8RRVf";
const distributor = "Cf5pS7DwXu3y5nzZP6LcmuVZA8uUd1Pvi61Fan9oMvwv";
const userId = "did:privy:offline-user";
const key = "claim-key-abcdef123456";
const now = 1_800_000_000_000;
const identity: PreparedPayout = {
  signature: "test-sig", messageHash: "test-hash", blockhash: "test-block", lastValidBlockHeight: "42",
};

function fixture() {
  const claims = new Map<string, ClaimRecord>();
  const attempts = new Map<string, PayoutAttempt>();
  let submissions = 0;
  let preparations = 0;
  let verdict: "delivered" | "failed" | "uncertain" = "uncertain";
  const store: DurableClaimStore = {
    async reserve(request) {
      const prior = claims.get(request.idempotencyKey);
      if (prior) return { kind: "replay", record: prior };
      const record = { ...request, status: "pending", createdAt: now, signature: null } as const;
      claims.set(request.idempotencyKey, record);
      return { kind: "reserved", record };
    },
    async find(id) { return claims.get(id) ?? null; },
    async list() { return [...claims.values()]; },
    async insertIfAbsent() { throw new Error("Unexpected bypass of reservation"); },
    async update() { throw new Error("Unexpected unguarded update"); },
    async close() {},
    async findRecoverableClaim(recipient, user) {
      // Mirrors the durable store: the latest pending claim for the verified
      // wallet and user, preferring an unresolved (journaled/signed) one and
      // including an unprepared reservation that can be resumed.
      return [...claims.values()]
        .filter((claim) => claim.wallet === recipient && claim.userId === user && claim.status === "pending")
        .sort((a, b) => {
          const unresolvedA = attempts.has(a.idempotencyKey) ? 1 : 0;
          const unresolvedB = attempts.has(b.idempotencyKey) ? 1 : 0;
          return unresolvedB - unresolvedA || b.createdAt - a.createdAt;
        })[0] ?? null;
    },
    async findPayout(id) { return attempts.get(id) ?? null; },
    async expireUnpreparedPayout() { return false; },
    async preparePayout(id, prepared) {
      assert.ok(claims.has(id));
      if (attempts.has(id)) return false;
      attempts.set(id, { ...prepared, state: "prepared", preparedAt: now, submittedAt: null, finishedAt: null });
      return true;
    },
    async markPayoutSubmitted(id, signature) {
      assert.ok(claims.has(id));
      const current = attempts.get(id);
      assert.equal(current?.signature, signature);
      attempts.set(id, { ...current!, state: "submitted", submittedAt: now });
    },
    async finishPayout(id, signature, state) {
      const current = attempts.get(id);
      assert.equal(current?.signature, signature);
      attempts.set(id, { ...current!, state, finishedAt: now });
      claims.set(id, { ...claims.get(id)!, status: state, signature });
    },
  };
  const input: ClaimInput = {
    mode: "claim", token: "verified", wallet, idempotencyKey: key, now: () => now,
    config: { ok: true, config: { distributor, policy: DEFAULT_CLAIM_POLICY } },
    store,
    access: async (token, recipient) => authorizeRecipient({
      wallet: recipient,
      userId: token === "verified" ? userId : token === "other-user" ? "did:privy:other" : null,
      wallets: [wallet],
    }),
    inventory: async () => ({
      genesisHash: "fixture", mintsVerified: true, inventorySufficient: true, solSufficient: true,
      missingRecipientAccounts: true, distributorBalanceLamports: "100000000",
    }),
    execution: {
      async prepare(recipient) {
        assert.equal(recipient, wallet);
        preparations += 1;
        return {
          identity,
          async submit(journaled) {
            assert.deepEqual(journaled, identity);
            assert.equal(attempts.get(key)?.signature, identity.signature, "identity must be durable before send");
            submissions += 1;
            throw new Error("timeout after a potential broadcast");
          },
        };
      },
      async reconcile(recipient, journaled) {
        assert.equal(recipient, wallet);
        assert.equal(journaled.signature, identity.signature);
        return verdict;
      },
    },
  };
  return {
    input, store, claims, get submissions() { return submissions; }, get preparations() { return preparations; },
    setVerdict(value: typeof verdict) { verdict = value; },
    run(overrides: Partial<ClaimInput> = {}) { return handleFaucetClaim({ ...input, ...overrides }); },
  };
}

test("disabled configuration or absent execution fails before authentication or database access", async () => {
  const f = fixture();
  const access = async () => { throw new Error("unexpected authentication"); };
  assert.deepEqual(await f.run({ config: { ok: false, reason: "disabled" }, access }),
    { ok: false, code: "disabled" });
  assert.deepEqual(await f.run({ execution: null, access }),
    { ok: false, code: "distribution-not-activated" });
  assert.deepEqual(await f.run({ store: null, access }),
    { ok: false, code: "claim-store-unavailable" });
  assert.equal(f.claims.size, 0);
});

test("authentication, association and idempotency key gate all writes and signing", async () => {
  const f = fixture();
  assert.deepEqual(await f.run({ token: undefined }), { ok: false, code: "unauthenticated" });
  assert.deepEqual(await f.run({ wallet: distributor }), { ok: false, code: "unauthorized-wallet" });
  assert.deepEqual(await f.run({ idempotencyKey: "short" }), { ok: false, code: "invalid-request" });
  assert.equal(f.claims.size, 0);
  assert.equal(f.preparations, 0);
});

test("concurrent requests send once and a timeout only reconciles the journal after restart", async () => {
  const f = fixture();
  assert.deepEqual(await Promise.all([f.run(), f.run(), f.run()]),
    Array.from({ length: 3 }, () => ({ ok: true, state: "pending" })));
  assert.equal(f.submissions, 1);
  assert.equal(f.claims.size, 1);
  const input = { ...f.input, mode: "status" as const, idempotencyKey: undefined };
  assert.deepEqual(await handleFaucetClaim(input), { ok: true, state: "pending" });
  assert.equal((await f.store.find(key))?.status, "pending");
  f.setVerdict("delivered");
  assert.deepEqual(await handleFaucetClaim(input), { ok: true, state: "confirmed" });
  assert.deepEqual(await f.run(), { ok: true, state: "confirmed" });
  assert.equal(f.submissions, 1);
  assert.deepEqual(await f.run({ token: "other-user" }), { ok: false, code: "idempotency-key-conflict" });
  assert.deepEqual(await f.run({ token: "other-user", idempotencyKey: undefined, mode: "status" }),
    { ok: true, state: "absent" });
});

test("a failed journal write never allows send and a status check never prepares", async () => {
  const f = fixture();
  f.store.preparePayout = async () => { throw new Error("sensitive db error"); };
  assert.deepEqual(await f.run(), { ok: false, code: "claim-store-unavailable" });
  assert.deepEqual(await f.run({ mode: "status" }), { ok: true, state: "reserved" });
  assert.equal(f.preparations, 1);
  assert.equal(f.submissions, 0);
});

test("only a finalized failure result transitions a journaled pending claim to failed", async () => {
  const f = fixture();
  await f.run();
  f.setVerdict("failed");
  assert.deepEqual(await f.run({ mode: "status" }), { ok: true, state: "failed" });
  assert.deepEqual(await f.run(), { ok: true, state: "failed" });
  assert.equal(f.submissions, 1);
});

test("a browser that lost its claim key recovers the active claim by wallet and user", async () => {
  const f = fixture();
  assert.deepEqual(await f.run(), { ok: true, state: "pending" });
  // A new browser or cleared storage has no stored idempotency key.
  const recovered = { ...f.input, idempotencyKey: undefined };
  assert.deepEqual(await handleFaucetClaim({ ...recovered, mode: "status" }), { ok: true, state: "pending" });
  assert.deepEqual(await handleFaucetClaim({ ...recovered, mode: "resume" }), { ok: true, state: "pending" });
  assert.equal(f.submissions, 1, "recovery never starts a second payout");
  assert.equal(f.preparations, 1);
});

test("an unprepared reservation can be resumed after storage loss without creating a new claim", async () => {
  const f = fixture();
  const noPrepare = { ...f.input.execution!, prepare: async () => null };
  assert.deepEqual(await f.run({ execution: noPrepare }), { ok: true, state: "reserved" });
  assert.deepEqual(await handleFaucetClaim({
    ...f.input, idempotencyKey: undefined, mode: "resume", execution: noPrepare,
  }), { ok: true, state: "reserved" });
  assert.equal(f.claims.size, 1, "resume did not create a replacement claim");
  assert.equal(f.submissions, 0);
});

test("a stale confirmed key cannot hide a newer pending claim for the same wallet", async () => {
  const f = fixture();
  await f.run();
  f.setVerdict("delivered");
  assert.deepEqual(await f.run({ mode: "status" }), { ok: true, state: "confirmed" });
  // A newer reservation with no journal entry exists for the same verified user and wallet.
  await f.store.reserve({ wallet, userId, idempotencyKey: "newer-reservation-00001", now });
  // The old key still resolves to a terminal claim, but status surfaces the newer active one.
  assert.deepEqual(await f.run({ mode: "status", idempotencyKey: key }), { ok: true, state: "reserved" });
  assert.equal(f.submissions, 1, "no second payout was prepared while reconciling");
});

test("the service still delegates policy to the atomic store", () => {
  const service = readFileSync(new URL("../lib/debro-direct/faucet/service.mts", import.meta.url), "utf8");
  assert.doesNotMatch(service, /\.list\(\)|evaluateClaim/u);
  assert.match(service, /store\.reserve\(/u);
});
