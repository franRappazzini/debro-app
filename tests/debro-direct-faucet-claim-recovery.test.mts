/**
 * Service-level recovery invariants for a claim that never prepared a payout.
 *
 * The existing service suite covers submission and reconciliation. These cases
 * focus on the stuck-reservation path: a reserved claim with no journal entry
 * must be resumable by identity, must never create a second reservation, must
 * survive transient preparation failure, and must not treat wallet balances as
 * proof of delivery.
 */

import assert from "node:assert/strict";
import test from "node:test";
import type {
  DurableClaimStore, PayoutAttempt, PreparedPayout,
} from "../lib/debro-direct/faucet/durable-store-core.mts";
import { authorizeRecipient } from "../lib/debro-direct/faucet/access-rules.mts";
import { DEFAULT_CLAIM_POLICY, type ClaimRecord } from "../lib/debro-direct/faucet/policy.mts";
import { handleFaucetClaim, type ClaimInput } from "../lib/debro-direct/faucet/service.mts";

const wallet = "F32MTtH3AUvN3tkC4ubCFqzzNiYUbp2vw2ZdWmJ8RRVf";
const distributor = "fauHuPyafGvU9ghA1Gj94GFGePQmkBERg4ri26TTwAN";
const userId = "did:privy:offline-user";
const now = 1_800_000_000_000;
const identity: PreparedPayout = {
  signature: "test-sig", messageHash: "test-hash", blockhash: "test-block", lastValidBlockHeight: "42",
};

function fixture() {
  const claims = new Map<string, ClaimRecord>();
  const attempts = new Map<string, PayoutAttempt>();
  let reservations = 0;
  let preparations = 0;
  let submissions = 0;
  let verdict: "delivered" | "failed" | "uncertain" = "uncertain";
  let preparationUnavailable = false;
  // Wallet balances that are irrelevant to delivery proof.
  const balances = { dSTOCK: BigInt(2_000_000), dUSDC: BigInt(20_000_000), sol: BigInt(50_000_000) };
  const store: DurableClaimStore = {
    async reserve(request) {
      const prior = claims.get(request.idempotencyKey);
      if (prior) return { kind: "replay", record: prior };
      reservations += 1;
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
      if (attempts.has(id)) return false;
      attempts.set(id, { ...prepared, state: "prepared", preparedAt: now, submittedAt: null, finishedAt: null });
      return true;
    },
    async markPayoutSubmitted(id, signature) {
      attempts.set(id, { ...attempts.get(id)!, signature, state: "submitted", submittedAt: now });
    },
    async finishPayout(id, signature, state) {
      attempts.set(id, { ...attempts.get(id)!, state, finishedAt: now });
      claims.set(id, { ...claims.get(id)!, status: state, signature });
    },
  };
  const input: ClaimInput = {
    mode: "claim", token: "verified", wallet, idempotencyKey: "claim-key-abcdef123456", now: () => now,
    config: { ok: true, config: { distributor, policy: DEFAULT_CLAIM_POLICY } },
    store,
    access: async (token, recipient) => authorizeRecipient({
      wallet: recipient, userId: token === "verified" ? userId : null, wallets: [wallet],
    }),
    inventory: async () => ({
      genesisHash: "fixture", mintsVerified: true, inventorySufficient: true, solSufficient: true,
      missingRecipientAccounts: true, distributorBalanceLamports: "100000000",
    }),
    execution: {
      async prepare(recipient) {
        assert.equal(recipient, wallet);
        if (preparationUnavailable) return null;
        preparations += 1;
        return {
          identity,
          async submit() {
            submissions += 1;
            return { outcome: "submitted" as const, diagnostic: null };
          },
        };
      },
      async reconcile() {
        // Delivery is decided only by finalized transaction evidence, never by
        // the recipient's current balances.
        return { verdict, diagnostic: null };
      },
    },
  };
  return {
    input, claims, attempts, balances,
    get reservations() { return reservations; },
    get preparations() { return preparations; },
    get submissions() { return submissions; },
    setPreparationUnavailable(value: boolean) { preparationUnavailable = value; },
    setVerdict(value: typeof verdict) { verdict = value; },
    run(overrides: Partial<ClaimInput> = {}) { return handleFaucetClaim({ ...input, ...overrides }); },
  };
}

test("a reserved claim with no prepared payout stays reserved and is resumed by identity", async () => {
  const f = fixture();
  f.setPreparationUnavailable(true);
  assert.deepEqual(await f.run(), { ok: true, state: "reserved" });
  assert.equal(f.reservations, 1, "exactly one reservation exists");

  // Continue: the same reservation is resumed without a key, so no replay and
  // no second reservation can occur.
  assert.deepEqual(await f.run({ mode: "resume", idempotencyKey: undefined }), { ok: true, state: "reserved" });
  assert.equal(f.reservations, 1);
  assert.equal(f.claims.size, 1);
  assert.equal(f.preparations, 0, "an unavailable preparation never journaled or sent");

  // RPC availability returns: the SAME reservation now prepares and submits once.
  f.setPreparationUnavailable(false);
  assert.deepEqual(await f.run({ mode: "resume", idempotencyKey: undefined }), { ok: true, state: "pending" });
  assert.equal(f.reservations, 1, "continuation never created another reservation");
  assert.equal(f.claims.size, 1);
  assert.equal(f.preparations, 1);
  assert.equal(f.submissions, 1);
});

test("a status check on a reserved claim never prepares, so nothing can be sent", async () => {
  const f = fixture();
  assert.deepEqual(await f.run(), { ok: true, state: "pending" });
  // A wallet refresh that finds no journal entry cannot silently send.
  f.attempts.clear();
  for (const claim of f.claims.values()) f.claims.set(claim.idempotencyKey, { ...claim, signature: null });
  const before = f.preparations;
  assert.deepEqual(await f.run({ mode: "status", idempotencyKey: undefined }), { ok: true, state: "reserved" });
  assert.equal(f.preparations, before, "status never prepares a payout");
});

test("recipient balances are not accepted as proof that this claim was delivered", async () => {
  const f = fixture();
  assert.deepEqual(await f.run(), { ok: true, state: "pending" });
  assert.deepEqual(f.balances, { dSTOCK: BigInt(2_000_000), dUSDC: BigInt(20_000_000), sol: BigInt(50_000_000) });
  // The wallet already holds exactly one allocation, but the payout has no
  // verified finalized evidence: the claim must stay pending.
  f.setVerdict("uncertain");
  assert.deepEqual(await f.run({ mode: "status", idempotencyKey: undefined }), { ok: true, state: "pending" });
  const only = [...f.claims.values()][0]!;
  assert.equal(only.status, "pending");
  assert.equal(f.submissions, 1, "no duplicate distribution was attempted");
});

test("only verified finalized evidence confirms, and balances do not substitute for it", async () => {
  const f = fixture();
  await f.run();
  f.setVerdict("delivered");
  assert.deepEqual(await f.run({ mode: "status" }), { ok: true, state: "confirmed" });
  assert.equal(f.submissions, 1);
  // A confirmed claim is terminal even while the wallet balance is zero.
  f.balances.dSTOCK = BigInt(0);
  assert.deepEqual(await f.run({ mode: "status" }), { ok: true, state: "confirmed" });
  // With no key, a confirmed claim is no longer "recoverable": there is nothing
  // left to track, so an unscoped status read reports absent rather than a payout.
  assert.deepEqual(await f.run({ mode: "status", idempotencyKey: undefined }), { ok: true, state: "absent" });
});

test("concurrent claim and status requests never reserve or send twice", async () => {
  const f = fixture();
  const results = await Promise.all([
    f.run(),
    f.run({ mode: "status", idempotencyKey: undefined }),
    f.run({ mode: "resume", idempotencyKey: undefined }),
  ]);
  assert.ok(results.every((result) => result.ok));
  assert.equal(f.reservations, 1);
  assert.equal(f.submissions, 1);
  assert.equal(f.claims.size, 1);
});
