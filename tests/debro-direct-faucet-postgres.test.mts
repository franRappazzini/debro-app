/**
 * Real PostgreSQL checks for the durable claim store.
 *
 * Requires a disposable loopback database whose name starts with
 * `debro_faucet_test`. The URL may be supplied directly via
 * DEBRO_DIRECT_FAUCET_TEST_DATABASE_URL or as separate
 * DEBRO_DIRECT_FAUCET_TEST_DB_* parts (CI). Any other target is refused before
 * a connection is opened, so these tests cannot touch a Neon branch.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, beforeEach, describe, test } from "node:test";
import {
  createFaucetSql,
  type FaucetSql,
} from "../lib/debro-direct/faucet/database-config.mts";
import { checkFaucetStorage } from "../lib/debro-direct/faucet/database-health-core.mts";
import type { FaucetConfigResult } from "../lib/debro-direct/faucet/gates.mts";
import type { FaucetInventoryDTO } from "../lib/debro-direct/faucet/inventory-rules.mts";
import {
  reserveFaucetClaim,
  type FaucetReservationResult,
  type ReservationInput,
} from "../lib/debro-direct/faucet/service.mts";
import {
  createPostgresClaimStore,
  type DurableClaimStore,
  type PreparedPayout,
} from "../lib/debro-direct/faucet/durable-store-core.mts";
import {
  CLAIM_WINDOW_MS,
  DEFAULT_CLAIM_POLICY,
  type ClaimPolicy,
  type ClaimRequest,
} from "../lib/debro-direct/faucet/policy.mts";

const scheme = ["postgres", ":"].join("") + "//";
const loopback = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

function disposableUrl(): string | null {
  const env = process.env;
  let raw = env.DEBRO_DIRECT_FAUCET_TEST_DATABASE_URL;
  if (!raw) {
    const user = env.DEBRO_DIRECT_FAUCET_TEST_DB_USER;
    const password = env.DEBRO_DIRECT_FAUCET_TEST_DB_PASSWORD;
    const host = env.DEBRO_DIRECT_FAUCET_TEST_DB_HOST;
    const port = env.DEBRO_DIRECT_FAUCET_TEST_DB_PORT;
    const name = env.DEBRO_DIRECT_FAUCET_TEST_DB_NAME;
    if (!user || !password || !host || !port || !name) return null;
    raw = `${scheme}${encodeURIComponent(user)}:${encodeURIComponent(password)}@${host}:${port}/${encodeURIComponent(name)}?sslmode=disable`;
  }
  const parsed = new URL(raw);
  const name = decodeURIComponent(parsed.pathname.slice(1));
  if (!loopback.has(parsed.hostname.toLowerCase()) || !name.startsWith("debro_faucet_test")) {
    throw new Error("Refusing integration tests against a non-disposable database");
  }
  return raw;
}

const url = disposableUrl();
const claimsMigration = readFileSync(
  new URL("../db/migrations/0001_debro_direct_faucet.sql", import.meta.url),
  "utf8",
);
const payoutMigration = readFileSync(
  new URL("../db/migrations/0002_debro_direct_faucet_payout_attempts.sql", import.meta.url),
  "utf8",
);
const base = 1_800_000_000_000;
const walletA = "F32MTtH3AUvN3tkC4ubCFqzzNiYUbp2vw2ZdWmJ8RRVf";
const walletB = "976z3xF7CaYHm5ayY1sPSVDKH8RS48jAji12sGdeq3e8";
const userA = "did:privy:synthetic-a";
const userB = "did:privy:synthetic-b";

const inventoryOk: FaucetInventoryDTO = {
  genesisHash: "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
  mintsVerified: true, inventorySufficient: true, solSufficient: true,
  missingRecipientAccounts: true, distributorBalanceLamports: "100000000",
};
const configOk: FaucetConfigResult = {
  ok: true, config: { distributor: walletB, policy: DEFAULT_CLAIM_POLICY },
};

/**
 * Test-only cap. The production default is 1,000; the small-cap contention
 * checks below use 25 so they stay fast and deterministic. Only the injected
 * store policy is lowered, never the production default or the public route.
 */
const SMALL_CAP_CLAIM_POLICY: ClaimPolicy = {
  ...DEFAULT_CLAIM_POLICY,
  globalMaxClaims: 25,
};
const smallCapConfig: FaucetConfigResult = {
  ok: true, config: { distributor: walletB, policy: SMALL_CAP_CLAIM_POLICY },
};

test("production global cap is 1,000 and test-only contention cap is 25", () => {
  assert.equal(DEFAULT_CLAIM_POLICY.globalMaxClaims, 1000);
  assert.equal(SMALL_CAP_CLAIM_POLICY.globalMaxClaims, 25);
  assert.equal(SMALL_CAP_CLAIM_POLICY.cooldownMs, DEFAULT_CLAIM_POLICY.cooldownMs);
  assert.equal(SMALL_CAP_CLAIM_POLICY.maxPerWalletPerDay, DEFAULT_CLAIM_POLICY.maxPerWalletPerDay);
  assert.equal(SMALL_CAP_CLAIM_POLICY.maxPerUserPerDay, DEFAULT_CLAIM_POLICY.maxPerUserPerDay);
});

function req(over: Partial<ClaimRequest> = {}): ClaimRequest {
  return {
    wallet: walletA,
    userId: userA,
    idempotencyKey: "reserve-key-00000001",
    now: base,
    ...over,
  };
}

function payout(index = 1): PreparedPayout {
  return {
    signature: `synthetic-signature-${index}`,
    messageHash: index.toString(16).padStart(64, "0"),
    blockhash: "synthetic-blockhash",
    lastValidBlockHeight: "9007199254740993",
  };
}

interface Seed {
  key: string;
  wallet: string;
  user: string;
  createdAt: number;
  status?: "pending" | "confirmed" | "failed";
  signature?: string | null;
}

describe("durable faucet store against real PostgreSQL", { skip: url === null }, () => {
  let sql: FaucetSql;
  let store: DurableClaimStore;
  let smallCapStore: DurableClaimStore;

  function reservation(over: Partial<ReservationInput> = {}): ReservationInput {
    return {
      token: "valid-token",
      wallet: walletA,
      idempotencyKey: "atomic-key-000000001",
      config: configOk,
      store,
      access: async () => ({ ok: true, reason: null, userId: userA, wallet: walletA }),
      inventory: async () => inventoryOk,
      now: () => base,
      ...over,
    };
  }

  before(async () => {
    sql = createFaucetSql(url!, { max: 6 });
    await sql.unsafe(claimsMigration);
    await sql.unsafe(payoutMigration);
    store = createPostgresClaimStore(sql, DEFAULT_CLAIM_POLICY, () => base);
    smallCapStore = createPostgresClaimStore(sql, SMALL_CAP_CLAIM_POLICY, () => base);
  });

  async function clearClaims(): Promise<void> {
    await sql`TRUNCATE debro_direct.faucet_payout_attempts, debro_direct.faucet_claims`;
  }

  beforeEach(clearClaims);

  after(async () => {
    await sql?.end({ timeout: 2 });
  });

  async function seed(rows: readonly Seed[]): Promise<void> {
    for (const row of rows) {
      const timestamp = new Date(row.createdAt).toISOString();
      await sql`
        INSERT INTO debro_direct.faucet_claims
          (idempotency_key, privy_user_id, wallet_address, status, transaction_signature,
           created_at, updated_at)
        VALUES (${row.key}, ${row.user}, ${row.wallet}, ${row.status ?? "pending"},
                ${row.signature ?? null}, ${timestamp}, ${timestamp})
      `;
    }
  }

  test("migration creates the schema, indexes, status checks and singleton lock", async () => {
    const columns = await sql`
      SELECT column_name, data_type, is_nullable
      FROM information_schema.columns
      WHERE table_schema = 'debro_direct' AND table_name = 'faucet_claims'
      ORDER BY column_name
    `;
    assert.deepEqual(columns.map((row) => [row.column_name, row.data_type, row.is_nullable]), [
      ["created_at", "timestamp with time zone", "NO"],
      ["idempotency_key", "text", "NO"],
      ["privy_user_id", "text", "NO"],
      ["status", "text", "NO"],
      ["transaction_signature", "text", "YES"],
      ["updated_at", "timestamp with time zone", "NO"],
      ["wallet_address", "text", "NO"],
    ]);
    const checks = await sql`
      SELECT conname FROM pg_constraint
      WHERE conrelid = 'debro_direct.faucet_claims'::regclass AND contype = 'c'
      ORDER BY conname
    `;
    assert.deepEqual(checks.map((row) => row.conname), [
      "faucet_claims_confirmed_signature_check",
      "faucet_claims_status_check",
    ]);
    const indexes = await sql`
      SELECT indexname FROM pg_indexes
      WHERE schemaname = 'debro_direct' AND tablename = 'faucet_claims'
    `;
    const names = indexes.map((row) => row.indexname);
    for (const name of ["faucet_claims_wallet_created_idx", "faucet_claims_user_created_idx",
      "faucet_claims_status_created_idx", "faucet_claims_pkey"]) {
      assert.ok(names.includes(name), `missing index ${name}`);
    }
    const locks = await sql`SELECT id FROM debro_direct.faucet_claim_lock`;
    assert.deepEqual(locks.map((row) => row.id), [1]);
  });

  test("migration is idempotent and never destroys existing claims", async () => {
    const first = await store.reserve(req());
    assert.equal(first.kind, "reserved");
    await sql.unsafe(claimsMigration);
    await sql.unsafe(claimsMigration);
    assert.deepEqual((await store.list()).map((row) => row.idempotencyKey), [req().idempotencyKey]);
    const locks = await sql`SELECT id FROM debro_direct.faucet_claim_lock`;
    assert.equal(locks.length, 1);
  });

  test("the payout migration preserves legacy rows and is idempotent with an existing attempt", async () => {
    await sql`DROP TABLE debro_direct.faucet_payout_attempts`;
    const pendingKey = req().idempotencyKey;
    const legacy = [
      { key: pendingKey, wallet: walletA, user: userA, createdAt: base },
      { key: "legacy-signed-pending", wallet: walletB, user: userB, createdAt: base,
        status: "pending", signature: "legacy-submitted" },
      { key: "legacy-confirmed-key", wallet: walletB, user: userB, createdAt: base,
        status: "confirmed", signature: "legacy-confirmation" },
      { key: "legacy-failed-key-001", wallet: walletB, user: userB, createdAt: base,
        status: "failed" },
    ] satisfies Seed[];
    let beforeMigration;
    try {
      await seed(legacy);
      beforeMigration = await store.list();
    } finally {
      await sql.unsafe(payoutMigration);
    }
    assert.deepEqual(await store.list(), beforeMigration);
    for (const record of beforeMigration) {
      assert.equal(await store.findPayout(record.idempotencyKey), null);
      if (record.idempotencyKey !== pendingKey) {
        assert.equal(await store.preparePayout(record.idempotencyKey, payout()), false);
      }
    }
    assert.equal(await store.preparePayout(pendingKey, payout()), true);
    await sql.unsafe(payoutMigration);
    assert.deepEqual(await store.list(), beforeMigration);
    assert.deepEqual(await store.findPayout(pendingKey), {
      ...payout(), state: "prepared", preparedAt: base, submittedAt: null, finishedAt: null,
    });
  });

  test("the fixed SOL leg needs no schema change and cannot produce a second payout", async () => {
    // Historical token-only claims and their journal rows keep the same shape.
    // There is no per-claim SOL amount column and no migration is added.
    for (const table of ["faucet_claims", "faucet_payout_attempts"]) {
      const columns = await sql`
        SELECT column_name FROM information_schema.columns
        WHERE table_schema = 'debro_direct' AND table_name = ${table}
      `;
      assert.equal(columns.some((row) => /sol|lamport/i.test(String(row.column_name))), false,
        `${table} must not encode the fixed SOL amount`);
    }
    const key = req().idempotencyKey;
    assert.equal((await store.reserve(req())).kind, "reserved");
    const first = payout(1);
    assert.equal(await store.preparePayout(key, first), true);
    assert.equal(await store.preparePayout(key, payout(2)), false);
    const attempts = await sql`
      SELECT idempotency_key, signature FROM debro_direct.faucet_payout_attempts
      WHERE idempotency_key = ${key}
    `;
    assert.equal(attempts.length, 1, "one durable identity per claim, never a second SOL payment");
    assert.equal(attempts[0]!.signature, first.signature);
  });

  test("only one contender can prepare a claim and its signature cannot be reused", async () => {
    const key = req().idempotencyKey;
    const reservation = await store.reserve(req());
    assert.equal(reservation.kind, "reserved");
    const otherKey = "second-payout-key-001";
    assert.equal((await store.reserve(req({ idempotencyKey: otherKey, wallet: walletB, userId: userB }))).kind,
      "reserved");
    const other = createPostgresClaimStore(createFaucetSql(url!), DEFAULT_CLAIM_POLICY, () => base);
    const contenders = Array.from({ length: 12 }, (_, index) => payout(index));
    try {
      const results = await Promise.all(contenders.map((attempt, index) =>
        (index % 2 === 0 ? store : other).preparePayout(key, attempt)));
      assert.equal(results.filter(Boolean).length, 1);
      const winner = contenders[results.indexOf(true)]!;
      assert.deepEqual(await other.findPayout(key), {
        ...winner, state: "prepared", preparedAt: base, submittedAt: null, finishedAt: null,
      });
      assert.deepEqual(await store.find(key), reservation.record);
      assert.equal(await store.preparePayout(key, winner), false);
      await other.finishPayout(key, winner.signature, "failed");
      assert.equal(await store.preparePayout(key, payout(99)), false);
      assert.equal(await other.preparePayout(otherKey, winner), false);
      assert.equal(await store.findPayout(otherKey), null);
      assert.equal(await store.preparePayout(otherKey, payout(99)), true);
      assert.equal(await store.preparePayout("missing-claim-00001", payout(100)), false);
    } finally {
      await other.close();
    }
  });

  test("legacy update and preparation cannot both win on the same pending claim", async () => {
    const result = await store.reserve(req());
    assert.equal(result.kind, "reserved");
    const { record } = result;
    const outcomes = await Promise.allSettled([
      store.preparePayout(record.idempotencyKey, payout()),
      store.update({ ...record, status: "failed" }),
    ]);
    const [preparation, update] = outcomes;
    assert.equal(preparation.status, "fulfilled");
    if (preparation.value) {
      assert.equal(update.status, "rejected");
      assert.match(update.reason.message, /faucet claim has a payout attempt/u);
      assert.equal((await store.findPayout(record.idempotencyKey))?.state, "prepared");
      assert.deepEqual(await store.find(record.idempotencyKey), record);
    } else {
      assert.equal(update.status, "fulfilled");
      assert.equal(await store.findPayout(record.idempotencyKey), null);
      assert.equal((await store.find(record.idempotencyKey))?.status, "failed");
    }
  });

  test("submission and terminal races preserve the exact signature and first terminal state", async () => {
    const result = await store.reserve(req());
    assert.equal(result.kind, "reserved");
    const { record } = result;
    const key = record.idempotencyKey;
    const attempt = payout();
    assert.equal(await store.preparePayout(key, attempt), true);
    await store.markPayoutSubmitted(key, payout(2).signature);
    await store.finishPayout(key, payout(2).signature, "failed");
    assert.equal((await store.findPayout(key))?.state, "prepared");
    assert.deepEqual(await store.find(key), record);
    await assert.rejects(store.update({ ...record, status: "failed" }), /faucet claim has a payout attempt/u);

    const later = createPostgresClaimStore(sql, DEFAULT_CLAIM_POLICY, () => base + 1_000);
    await Promise.all([
      later.markPayoutSubmitted(key, attempt.signature),
      later.finishPayout(key, attempt.signature, "confirmed"),
      later.finishPayout(key, attempt.signature, "failed"),
    ]);
    const finished = await store.findPayout(key);
    assert.ok(finished?.state === "confirmed" || finished?.state === "failed");
    assert.equal(finished.finishedAt, base + 1_000);
    assert.ok(finished.submittedAt === null || finished.submittedAt === base + 1_000);
    const finalClaim = { ...record, status: finished.state, signature: attempt.signature };
    assert.deepEqual(await store.find(key), finalClaim);
    await store.markPayoutSubmitted(key, attempt.signature);
    await store.finishPayout(key, attempt.signature, finished.state === "confirmed" ? "failed" : "confirmed");
    await assert.rejects(store.update(record), /faucet claim has a payout attempt/u);
    assert.deepEqual(await store.find(key), finalClaim);
    assert.deepEqual(await store.findPayout(key), finished);
  });

  test("a payout INSERT error and a later claim UPDATE error roll back independently", async () => {
    const result = await store.reserve(req());
    assert.equal(result.kind, "reserved");
    const { record } = result;
    const key = record.idempotencyKey;
    const attempt = payout();
    await assert.rejects(store.preparePayout(key, { ...attempt, messageHash: "invalid" }), /check constraint/u);
    await assert.rejects(store.preparePayout(key, { ...attempt, lastValidBlockHeight: "1e9" }), /check constraint/u);
    assert.deepEqual(await store.find(key), record);
    assert.equal(await store.findPayout(key), null);
    assert.equal(await store.preparePayout(key, attempt), true);
    await store.markPayoutSubmitted(key, attempt.signature);
    const submitted = await store.findPayout(key);
    assert.deepEqual(submitted, {
      ...attempt, state: "submitted", preparedAt: base, submittedAt: base, finishedAt: null,
    });
    await sql`CREATE FUNCTION debro_test_fail_finish() RETURNS trigger LANGUAGE plpgsql AS
      'BEGIN RAISE EXCEPTION ''injected finalization failure''; END'`;
    await sql`CREATE TRIGGER debro_test_fail_finish_claims BEFORE UPDATE ON debro_direct.faucet_claims
      FOR EACH ROW EXECUTE FUNCTION debro_test_fail_finish()`;
    try {
      await assert.rejects(store.finishPayout(key, attempt.signature, "failed"), /injected finalization failure/u);
      assert.deepEqual(await store.find(key), record);
      assert.deepEqual(await store.findPayout(key), submitted);
    } finally {
      await sql`DROP TRIGGER debro_test_fail_finish_claims ON debro_direct.faucet_claims`;
      await sql`DROP FUNCTION debro_test_fail_finish()`;
    }
    await store.finishPayout(key, attempt.signature, "failed");
    assert.equal((await store.findPayout(key))?.state, "failed");
    assert.equal((await store.find(key))?.status, "failed");
  });

  test("a prepared attempt survives process restart and holds the wallet beyond the daily window", async () => {
    const key = req().idempotencyKey;
    const initial = createPostgresClaimStore(createFaucetSql(url!), DEFAULT_CLAIM_POLICY, () => base);
    try {
      assert.equal((await initial.reserve(req())).kind, "reserved");
      assert.equal(await initial.preparePayout(key, payout()), true);
    } finally {
      await initial.close();
    }

    const nextDay = base + CLAIM_WINDOW_MS;
    const restarted = createPostgresClaimStore(createFaucetSql(url!), DEFAULT_CLAIM_POLICY, () => nextDay);
    const newRequest = req({ idempotencyKey: "next-window-key-0001", userId: userB });
    try {
      const pending = await restarted.find(key);
      assert.equal(pending?.status, "pending");
      assert.deepEqual(await restarted.findPayout(key), {
        ...payout(), state: "prepared", preparedAt: base, submittedAt: null, finishedAt: null,
      });
      assert.deepEqual(await restarted.findRecoverableClaim(walletA, userA), pending);
      assert.equal(await restarted.findRecoverableClaim(walletB, userA), null);
      assert.equal(await restarted.findRecoverableClaim(walletA, userB), null);
      assert.deepEqual(await restarted.reserve(req()), { kind: "replay", record: pending });
      assert.deepEqual(await restarted.reserve(newRequest), { kind: "denied", reason: "claim-pending" });
      assert.equal(await restarted.preparePayout(key, payout(2)), false);
      await restarted.markPayoutSubmitted(key, payout().signature);
      assert.deepEqual(await restarted.reserve(newRequest), { kind: "denied", reason: "claim-pending" });
      await restarted.finishPayout(key, payout().signature, "failed");
      assert.equal(await restarted.findRecoverableClaim(walletA, userA), null);
      assert.equal((await restarted.reserve(newRequest)).kind, "reserved");
    } finally {
      await restarted.close();
    }
  });

  test("cross-browser recovery finds the scoped claim and prioritizes an unresolved hold", async () => {
    const key = req().idempotencyKey;
    const browserOne = createPostgresClaimStore(sql, DEFAULT_CLAIM_POLICY, () => base);
    assert.equal((await browserOne.reserve(req())).kind, "reserved");
    assert.equal(await browserOne.preparePayout(key, payout()), true);

    // A fresh browser lost its only copy of the idempotency key.
    const browserTwo = createPostgresClaimStore(sql, DEFAULT_CLAIM_POLICY, () => base + 1_000);
    const recovered = await browserTwo.findRecoverableClaim(walletA, userA);
    assert.deepEqual(recovered, await browserTwo.find(key));
    assert.equal(recovered?.status, "pending");
    assert.equal(await browserTwo.findRecoverableClaim(walletB, userA), null);
    assert.equal(await browserTwo.findRecoverableClaim(walletA, userB), null);

    // An old signed legacy hold outranks a newer unsigned reservation.
    await clearClaims();
    await seed([
      { key: "legacy-recovery-hold-01", wallet: walletA, user: userA,
        createdAt: base - 2 * CLAIM_WINDOW_MS, status: "pending", signature: "legacy-recovery-sig" },
      { key: "newer-unsigned-res-01", wallet: walletA, user: userA, createdAt: base + 500 },
    ]);
    assert.equal((await browserTwo.findRecoverableClaim(walletA, userA))?.idempotencyKey,
      "legacy-recovery-hold-01");
    assert.equal(await browserTwo.findRecoverableClaim(walletB, userA), null);
    assert.equal(await browserTwo.findRecoverableClaim(walletA, userB), null);
  });

  test("a stale unsigned reservation releases one global slot without losing replay", async () => {
    const policy = { ...DEFAULT_CLAIM_POLICY, globalMaxClaims: 1 };
    const capped = createPostgresClaimStore(sql, policy, () => base);
    const oldKey = req().idempotencyKey;
    const first = await capped.reserve(req());
    assert.equal(first.kind, "reserved");

    const nextDay = createPostgresClaimStore(sql, policy, () => base + CLAIM_WINDOW_MS);
    const fresh = req({ idempotencyKey: "fresh-window-key-0001", wallet: walletB, userId: userB });
    assert.equal((await nextDay.reserve(fresh)).kind, "reserved", "stale unsigned reservation expired");
    assert.equal((await capped.find(oldKey))?.status, "failed");
    assert.deepEqual(await capped.reserve(req()), { kind: "replay", record: { ...first.record, status: "failed" } });
    assert.equal(await nextDay.preparePayout(oldKey, payout()), false);

    // A journaled pending claim is never expired, even with the same cap and clock.
    await clearClaims();
    assert.equal((await capped.reserve(req())).kind, "reserved");
    assert.equal(await capped.preparePayout(oldKey, payout()), true);
    assert.deepEqual(await nextDay.reserve(fresh), { kind: "denied", reason: "global-budget" });
    assert.equal((await capped.find(oldKey))?.status, "pending");
  });

  test("a late confirmed finalization anchors cooldown and preserves the original claim time", async () => {
    const key = req().idempotencyKey;
    const attempt = payout();
    assert.equal((await store.reserve(req())).kind, "reserved");
    assert.equal(await store.preparePayout(key, attempt), true);
    await store.markPayoutSubmitted(key, attempt.signature);

    // The finish obtains the reservation mutex before the clock sample. Starting
    // the reservation here forces the late terminal update to commit first.
    const clockRead = Promise.withResolvers<void>();
    const late = createPostgresClaimStore(sql, DEFAULT_CLAIM_POLICY, () => {
      clockRead.resolve();
      return base + CLAIM_WINDOW_MS;
    });
    const finishing = late.finishPayout(key, attempt.signature, "confirmed");
    await clockRead.promise;
    const immediate = await late.reserve(req({ idempotencyKey: "late-retry-key-0001" }));
    await finishing;
    assert.deepEqual(immediate, { kind: "denied", reason: "cooldown" });

    const recorded = await store.find(key);
    assert.equal(recorded?.status, "confirmed");
    assert.equal(recorded?.createdAt, base, "the replay keeps its original reservation time");

    // A different wallet and user is unaffected by the wallet-scoped cooldown.
    assert.equal((await late.reserve(req({
      idempotencyKey: "other-user-key-00001", wallet: walletB, userId: userB,
    }))).kind, "reserved");

    // A full day after finalization the original wallet can claim again.
    const later = createPostgresClaimStore(sql, DEFAULT_CLAIM_POLICY, () => base + 2 * CLAIM_WINDOW_MS);
    assert.equal((await later.reserve(req({ idempotencyKey: "rollover-key-000001" }))).kind, "reserved");
  });

  test("a late authoritative failure frees the reservation before a concurrent retry", async () => {
    const key = req().idempotencyKey;
    const attempt = payout();
    assert.equal((await store.reserve(req())).kind, "reserved");
    assert.equal(await store.preparePayout(key, attempt), true);
    await store.markPayoutSubmitted(key, attempt.signature);

    const clockRead = Promise.withResolvers<void>();
    const late = createPostgresClaimStore(sql, DEFAULT_CLAIM_POLICY, () => {
      clockRead.resolve();
      return base + CLAIM_WINDOW_MS;
    });
    const finishing = late.finishPayout(key, attempt.signature, "failed");
    await clockRead.promise;
    const retry = await late.reserve(req({ idempotencyKey: "late-failed-retry-key" }));
    await finishing;
    assert.equal(retry.kind, "reserved", "authoritative failure released the wallet");
    assert.equal((await store.find(key))?.status, "failed");
  });

  test("signed legacy holds block their wallet across users and occupy user slots", async () => {
    const legacyKey = "legacy-signed-hold-key";
    await seed([{ key: legacyKey, wallet: walletA, user: userA,
      createdAt: base - 2 * CLAIM_WINDOW_MS, status: "pending", signature: "legacy-hold-signature" }]);

    assert.deepEqual(await store.reserve(req({ idempotencyKey: "legacy-hold-new-key-1" })),
      { kind: "denied", reason: "claim-pending" });
    assert.deepEqual(await store.reserve(req({ idempotencyKey: "legacy-hold-other-user", userId: userB })),
      { kind: "denied", reason: "claim-pending" });
    assert.equal(await store.preparePayout(legacyKey, payout()), false,
      "a signed legacy row cannot start a journal attempt");
    assert.equal((await store.findRecoverableClaim(walletA, userA))?.idempotencyKey, legacyKey);

    // The same user can still use a slot on another wallet.
    assert.equal((await store.reserve(req({
      idempotencyKey: "legacy-other-wallet-key", wallet: walletB,
    }))).kind, "reserved");

    // Authoritative resolution releases the hold while replay stays intact.
    const legacy = await store.find(legacyKey);
    await store.update({ ...legacy!, status: "failed" });
    assert.equal(await store.findRecoverableClaim(walletA, userA), null);
    assert.equal((await store.reserve(req({ idempotencyKey: "legacy-hold-new-key-2" }))).kind, "reserved");
  });

  test("unresolved signed rows consume daily user slots until authoritative resolution", async () => {
    await seed([0, 1, 2].map((index) => ({
      key: `legacy-slot-key-0000${index}`,
      wallet: `legacy-slot-wallet-${index}`,
      user: userA,
      createdAt: base - 2 * CLAIM_WINDOW_MS,
      status: "pending" as const,
      signature: `legacy-slot-sig-${index}`,
    })));
    assert.deepEqual(await store.reserve(req({
      idempotencyKey: "legacy-slot-new-key-1", wallet: "legacy-slot-new-wallet",
    })), { kind: "denied", reason: "user-limit" });
    const first = await store.find("legacy-slot-key-00000");
    await store.update({ ...first!, status: "failed" });
    assert.equal((await store.reserve(req({
      idempotencyKey: "legacy-slot-new-key-2", wallet: "legacy-slot-new-wallet",
    }))).kind, "reserved");
  });

  test("reservation and preparation cannot both win on a wallet at window rollover", async () => {
    const key = req().idempotencyKey;
    const newRequest = req({ idempotencyKey: "next-window-key-0002" });

    // Exact rollover: a fresh reservation may win, and the old one cannot prepare.
    assert.equal((await store.reserve(req())).kind, "reserved");
    const onBoundary = createPostgresClaimStore(sql, DEFAULT_CLAIM_POLICY, () => base + CLAIM_WINDOW_MS);
    const [newClaim, oldPrepared] = await Promise.all([
      onBoundary.reserve(newRequest), onBoundary.preparePayout(key, payout()),
    ]);
    assert.equal(newClaim.kind, "reserved");
    assert.equal(oldPrepared, false);
    assert.equal(await onBoundary.findPayout(key), null);
    assert.equal(await onBoundary.preparePayout(newRequest.idempotencyKey, payout(2)), true);

    // Start the new reservation while the old preparation holds the mutex.
    await clearClaims();
    assert.equal((await store.reserve(req())).kind, "reserved");
    const clockRead = Promise.withResolvers<void>();
    const beforeBoundary = createPostgresClaimStore(sql, DEFAULT_CLAIM_POLICY, () => {
      clockRead.resolve();
      return base + CLAIM_WINDOW_MS - 1;
    });
    const preparing = beforeBoundary.preparePayout(key, payout());
    await Promise.race([clockRead.promise, preparing]);
    const [prepared, reservation] = await Promise.all([preparing, onBoundary.reserve(newRequest)]);
    assert.equal(prepared, true);
    assert.deepEqual(reservation, { kind: "denied", reason: "claim-pending" });
  });

  test("expiration releases only an old reservation that never acquired a payout identity", async () => {
    const key = req().idempotencyKey;
    const second = req({ wallet: walletB, idempotencyKey: "expire-test-payout-0001" });
    assert.equal((await store.reserve(req())).kind, "reserved");
    assert.equal((await store.reserve(second)).kind, "reserved");
    assert.equal(await store.expireUnpreparedPayout(key), false);
    assert.equal(await store.preparePayout(second.idempotencyKey, payout()), true);

    const onBoundary = createPostgresClaimStore(sql, DEFAULT_CLAIM_POLICY, () => base + CLAIM_WINDOW_MS);
    assert.equal(await onBoundary.expireUnpreparedPayout(key), true);
    assert.equal((await store.find(key))?.status, "failed");
    assert.equal(await onBoundary.preparePayout(key, payout(2)), false);
    assert.equal(await onBoundary.expireUnpreparedPayout(second.idempotencyKey), false);
    assert.equal((await store.find(second.idempotencyKey))?.status, "pending");
    assert.equal((await store.findPayout(second.idempotencyKey))?.signature, payout().signature);
  });

  test("the database clock governs reservations and payout lifecycle timestamps by default", async () => {
    const dbClockStore = createPostgresClaimStore(sql);
    const [{ now: before }] = await sql<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
    const reservation = await dbClockStore.reserve(req({ now: 0 }));
    assert.equal(reservation.kind, "reserved");
    const key = reservation.record.idempotencyKey;
    assert.equal(await dbClockStore.preparePayout(key, payout()), true);
    await dbClockStore.markPayoutSubmitted(key, payout().signature);
    await dbClockStore.finishPayout(key, payout().signature, "confirmed");
    const attempt = await dbClockStore.findPayout(key);
    const [{ now: after }] = await sql<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
    assert.ok(attempt?.submittedAt != null && attempt.finishedAt != null);
    assert.ok(reservation.record.createdAt >= before.getTime());
    assert.ok(attempt.preparedAt >= reservation.record.createdAt);
    assert.ok(attempt.submittedAt >= attempt.preparedAt);
    assert.ok(attempt.finishedAt >= attempt.submittedAt && attempt.finishedAt <= after.getTime());
    const [{ same_time: sameTime }] = await sql<{ same_time: boolean }[]>`
      SELECT claim.updated_at = attempt.finished_at AS same_time
      FROM debro_direct.faucet_claims AS claim
      JOIN debro_direct.faucet_payout_attempts AS attempt USING (idempotency_key)
      WHERE idempotency_key = ${key}
    `;
    assert.equal(sameTime, true);
  });

  test("ambiguous and confirmed payouts consume budget, and authoritative failure frees quota", async () => {
    const policy = { ...DEFAULT_CLAIM_POLICY, globalMaxClaims: 1 };
    const capped = createPostgresClaimStore(sql, policy, () => base);
    const key = req().idempotencyKey;
    const other = req({ idempotencyKey: "other-budget-key-0001", wallet: walletB, userId: userB });
    assert.equal((await capped.reserve(req())).kind, "reserved");
    assert.equal(await capped.preparePayout(key, payout()), true);
    assert.deepEqual(await capped.reserve(other), { kind: "denied", reason: "global-budget" });
    await capped.finishPayout(key, payout().signature, "failed");
    const freshKey = "same-wallet-retry-001";
    assert.equal((await capped.reserve(req({ idempotencyKey: freshKey }))).kind, "reserved");
    assert.equal(await capped.preparePayout(freshKey, payout(2)), true);
    await capped.finishPayout(freshKey, payout(2).signature, "confirmed");
    const nextDay = createPostgresClaimStore(sql, policy, () => base + CLAIM_WINDOW_MS);
    assert.deepEqual(await nextDay.reserve(other), { kind: "denied", reason: "global-budget" });
  });

  test("insertion and retrieval keep a pending claim with no signature", async () => {
    const result = await store.reserve(req());
    assert.equal(result.kind, "reserved");
    assert.equal(result.record.status, "pending");
    assert.equal(result.record.signature, null);
    assert.deepEqual(await store.find(req().idempotencyKey), result.record);
    assert.deepEqual((await store.list()).map((row) => row.idempotencyKey), [req().idempotencyKey]);
  });

  test("updating an existing claim records status and signature, and cannot fake confirmation", async () => {
    const result = await store.reserve(req());
    assert.equal(result.kind, "reserved");
    const key = req().idempotencyKey;
    await assert.rejects(store.update({ ...result.record, status: "confirmed", signature: null }),
      /check constraint/u);
    const confirmed = { ...result.record, status: "confirmed" as const, signature: "sig-confirmed-0000001" };
    await store.update(confirmed);
    assert.deepEqual(await store.find(key), confirmed);
    await assert.rejects(store.update({ ...confirmed, idempotencyKey: "missing-key-00000001" }),
      /faucet claim not found/u);
  });

  test("duplicate keys replay and a key reused by another user conflicts", async () => {
    const first = await store.reserve(req());
    assert.equal(first.kind, "reserved");
    const replay = await store.reserve(req({ now: base + 1000 }));
    assert.deepEqual(replay, { kind: "replay", record: first.record });
    const conflict = await store.reserve(req({ userId: userB }));
    assert.deepEqual(conflict, { kind: "denied", reason: "idempotency-key-conflict" });
    assert.equal((await store.list()).length, 1);
    assert.equal(await store.insertIfAbsent({
      ...first.record, createdAt: base + 2000,
    }), null, "ClaimStore adapter cannot insert a second row");
  });

  test("concurrent requests with different keys cannot bypass the wallet cap", async () => {
    const results = await Promise.all(Array.from({ length: 10 }, (_, index) =>
      store.reserve(req({ idempotencyKey: `concurrent-key-${String(index).padStart(6, "0")}` }))));
    assert.equal(results.filter((result) => result.kind === "reserved").length, 1);
    assert.ok(results.filter((result) => result.kind === "denied").every((result) =>
      result.reason === "cooldown" || result.reason === "wallet-limit"));
    assert.equal((await store.list()).length, 1);
  });

  test("concurrent distinct wallets cannot exceed the test-only 25-claim budget", async () => {
    const results = await Promise.all(Array.from({ length: 30 }, (_, index) =>
      smallCapStore.reserve(req({
        wallet: `wallet-${String(index).padStart(3, "0")}`,
        userId: `did:privy:user-${String(index).padStart(3, "0")}`,
        idempotencyKey: `budget-key-${String(index).padStart(7, "0")}`,
      }))));
    assert.equal(results.filter((result) => result.kind === "reserved").length,
      SMALL_CAP_CLAIM_POLICY.globalMaxClaims);
    assert.ok(results.filter((result) => result.kind === "denied")
      .every((result) => result.reason === "global-budget"));
    assert.equal((await store.list()).length, SMALL_CAP_CLAIM_POLICY.globalMaxClaims);
  });

  test("wallet cooldown and per-wallet/per-user caps are enforced under the lock", async () => {
    const cooldown = await store.reserve(req());
    assert.equal(cooldown.kind, "reserved");
    assert.deepEqual(await store.reserve(req({
      idempotencyKey: "cooldown-key-00000001", now: base + 3_600_000,
    })), { kind: "denied", reason: "cooldown" });

    await clearClaims();
    const shortPolicy: ClaimPolicy = { ...DEFAULT_CLAIM_POLICY, cooldownMs: 60_000 };
    const capped = createPostgresClaimStore(sql, shortPolicy, () => base);
    await seed([
      { key: "wallet-key-00000001", wallet: walletA, user: userA, createdAt: base - 3_600_000 },
      { key: "wallet-key-00000002", wallet: walletA, user: userA, createdAt: base - 3_600_000 },
    ]);
    assert.deepEqual(await capped.reserve(req()), { kind: "denied", reason: "wallet-limit" });

    await clearClaims();
    await seed([0, 1, 2].map((index) => ({
      key: `user-key-0000000${index + 1}`,
      wallet: `wallet-user-${index}`,
      user: userA,
      createdAt: base - 3_600_000,
    })));
    assert.deepEqual(await capped.reserve(req()), { kind: "denied", reason: "user-limit" });
  });

  test("caller-supplied timestamps cannot bypass cooldown or daily caps", async () => {
    const year = 365 * 24 * 3_600_000;
    const first = await store.reserve(req({ now: base + year }));
    assert.equal(first.kind, "reserved");
    assert.equal(first.record.createdAt, base, "the server clock is stored, not caller time");
    const second = await store.reserve(req({
      idempotencyKey: "future-key-00000001", now: base - year,
    }));
    assert.deepEqual(second, { kind: "denied", reason: "cooldown" });
    assert.equal((await store.list()).length, 1);
  });

  test("global budget counts pending and confirmed claims, including old ones", async () => {
    // Unsigned reservations older than a day are expired before quota evaluation.
    // These legacy rows carry signatures, so they remain durable quota consumers.
    await seed(Array.from({ length: SMALL_CAP_CLAIM_POLICY.globalMaxClaims }, (_, index) => ({
      key: `global-key-${String(index).padStart(7, "0")}`,
      wallet: `global-wallet-${index}`,
      user: `did:privy:global-${index}`,
      createdAt: base - 25 * 3_600_000,
      status: index % 2 === 0 ? "pending" : "confirmed",
      signature: `sig-global-${String(index).padStart(7, "0")}`,
    })));
    assert.deepEqual(await smallCapStore.reserve(req()), { kind: "denied", reason: "global-budget" });
  });

  test("failed claims still do not consume the global budget", async () => {
    await seed(Array.from({ length: SMALL_CAP_CLAIM_POLICY.globalMaxClaims + 5 }, (_, index) => ({
      key: `failed-global-key-${String(index).padStart(6, "0")}`,
      wallet: `failed-wallet-${index}`,
      user: `did:privy:failed-${index}`,
      createdAt: base - 1000,
      status: "failed",
    })));
    assert.equal((await smallCapStore.reserve(req())).kind, "reserved");
    assert.equal((await store.list()).length, SMALL_CAP_CLAIM_POLICY.globalMaxClaims + 6);
  });

  test("failure after the decision rolls back and releases the lock", async () => {
    await sql.unsafe(
      "CREATE FUNCTION debro_test_fail_insert() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RAISE EXCEPTION ''injected failure''; END'",
    );
    await sql.unsafe(
      "CREATE TRIGGER debro_test_fail_claims BEFORE INSERT ON debro_direct.faucet_claims FOR EACH ROW EXECUTE FUNCTION debro_test_fail_insert()",
    );
    try {
      await assert.rejects(store.reserve(req()), /injected failure/u);
      assert.equal((await store.list()).length, 0, "failed reservation left no claim");
    } finally {
      await sql.unsafe("DROP TRIGGER debro_test_fail_claims ON debro_direct.faucet_claims");
      await sql.unsafe("DROP FUNCTION debro_test_fail_insert()");
    }
    const retry = await store.reserve(req());
    assert.equal(retry.kind, "reserved", "lock was released after rollback");
  });

  test("pending reservations keep their quota and are not auto-retried", async () => {
    const result = await store.reserve(req());
    assert.equal(result.kind, "reserved");
    const pending = await store.find(req().idempotencyKey);
    assert.equal(pending?.status, "pending");
    assert.equal(pending?.signature, null);
    assert.deepEqual(await store.reserve(req({
      idempotencyKey: "retry-key-000000001", now: base + 1000,
    })), { kind: "denied", reason: "cooldown" });
    assert.equal((await store.list()).length, 1, "retry did not create a second payout reservation");
  });

  test("health check is ready with the migrated tables and singleton lock", async () => {
    assert.equal(await checkFaucetStorage(() => sql), "ready");
    assert.equal(await checkFaucetStorage(() => sql, true), "ready");
    const locks = await sql`SELECT id FROM debro_direct.faucet_claim_lock`;
    assert.deepEqual(locks.map((row) => row.id), [1]);
  });

  test("activation readiness separately requires the payout migration", async () => {
    await sql`ALTER TABLE debro_direct.faucet_payout_attempts RENAME TO faucet_payout_attempts_health_hidden`;
    try {
      assert.equal(await checkFaucetStorage(() => sql), "ready");
      assert.equal(await checkFaucetStorage(() => sql, true), "unavailable");
    } finally {
      await sql`ALTER TABLE debro_direct.faucet_payout_attempts_health_hidden RENAME TO faucet_payout_attempts`;
    }
  });

  test("activation readiness requires journal privileges, not just table existence", async () => {
    const role = "faucet_restricted_probe";
    await sql.unsafe(`DO $$ BEGIN
      IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '${role}') THEN
        CREATE ROLE ${role} LOGIN PASSWORD 'local-test-only';
      ELSE
        ALTER ROLE ${role} WITH LOGIN PASSWORD 'local-test-only';
      END IF;
    END $$`);
    await sql.unsafe(`GRANT USAGE ON SCHEMA debro_direct TO ${role}`);
    await sql.unsafe(`GRANT SELECT, INSERT, UPDATE ON debro_direct.faucet_claims TO ${role}`);
    await sql.unsafe(`GRANT SELECT, UPDATE ON debro_direct.faucet_claim_lock TO ${role}`);
    await sql.unsafe(`REVOKE ALL ON debro_direct.faucet_payout_attempts FROM ${role}`);

    const restrictedUrl = new URL(url!);
    restrictedUrl.username = role;
    // A password is required by the URL parser; the disposable DB uses trust auth.
    restrictedUrl.password = "local-test-only";
    const restricted = createFaucetSql(restrictedUrl.toString(), { max: 1, connectTimeout: 1 });
    try {
      assert.equal(await checkFaucetStorage(() => restricted), "ready", "baseline schema is visible");
      assert.equal(await checkFaucetStorage(() => restricted, true), "unavailable", "journal privileges are required");
    } finally {
      await restricted.end({ timeout: 1 }).catch(() => {});
      await sql.unsafe(`REVOKE ALL ON debro_direct.faucet_claims FROM ${role}`);
      await sql.unsafe(`REVOKE ALL ON debro_direct.faucet_claim_lock FROM ${role}`);
      await sql.unsafe(`REVOKE ALL ON debro_direct.faucet_payout_attempts FROM ${role}`);
      await sql.unsafe(`REVOKE ALL ON SCHEMA debro_direct FROM ${role}`);
      await sql.unsafe(`DROP ROLE ${role}`);
    }
  });

  test("health check ignores claim rows and never changes them", async () => {
    const first = await store.reserve(req());
    assert.equal(first.kind, "reserved");
    assert.equal(await checkFaucetStorage(() => sql), "ready");
    assert.deepEqual((await store.list()).map((row) => row.idempotencyKey), [req().idempotencyKey]);
  });

  test("health check is unavailable when a required table is missing", async () => {
    for (const table of ["faucet_claims", "faucet_claim_lock"]) {
      await sql.unsafe(`ALTER TABLE debro_direct.${table} RENAME TO ${table}_health_hidden`);
      try {
        assert.equal(await checkFaucetStorage(() => sql), "unavailable", `missing ${table}`);
      } finally {
        await sql.unsafe(`ALTER TABLE debro_direct.${table}_health_hidden RENAME TO ${table}`);
      }
    }
  });

  test("health check is unavailable when the singleton lock row is missing", async () => {
    await sql.unsafe("DELETE FROM debro_direct.faucet_claim_lock WHERE id = 1");
    try {
      assert.equal(await checkFaucetStorage(() => sql), "unavailable");
    } finally {
      await sql.unsafe("INSERT INTO debro_direct.faucet_claim_lock (id) VALUES (1)");
    }
    assert.equal(await checkFaucetStorage(() => sql), "ready", "restored lock row");
  });

  test("internal reservation creates exactly one pending claim through the atomic store", async () => {
    const key = "atomic-key-000000001";
    assert.deepEqual(await reserveFaucetClaim(reservation()), {
      kind: "reserved", idempotencyKey: key, distributed: false,
    });
    const claims = await store.list();
    assert.deepEqual(claims.map((row) => row.idempotencyKey), [key]);
    assert.equal(claims[0]!.status, "pending");
    assert.equal(claims[0]!.signature, null);
  });

  test("an existing pending claim replays without a second reservation", async () => {
    const key = "atomic-key-000000002";
    assert.equal((await reserveFaucetClaim(reservation({ idempotencyKey: key }))).kind, "reserved");
    assert.deepEqual(await reserveFaucetClaim(reservation({ idempotencyKey: key })), {
      kind: "replay", idempotencyKey: key, distributed: false,
    });
    assert.equal((await store.list()).length, 1);
  });

  test("concurrent claims with one idempotency key create exactly one pending claim", async () => {
    const key = "atomic-key-000000003";
    const results = await Promise.all(Array.from({ length: 10 }, () =>
      reserveFaucetClaim(reservation({ idempotencyKey: key }))));
    assert.equal(results.filter((item) => item.kind === "reserved").length, 1);
    assert.equal(results.filter((item) => item.kind === "replay").length, 9);
    assert.equal((await store.list()).length, 1);
  });

  test("concurrent different keys from one wallet cannot bypass the caps", async () => {
    const results = await Promise.all(Array.from({ length: 10 }, (_, index) =>
      reserveFaucetClaim(reservation({
        idempotencyKey: `atomic-wallet-key-${String(index).padStart(6, "0")}`,
      }))));
    assert.equal(results.filter((item) => item.kind === "reserved").length, 1);
    assert.ok(results.filter((item) => item.kind === "denied").every((item) =>
      item.kind === "denied" && (item.reason === "cooldown" || item.reason === "wallet-limit")));
    assert.equal((await store.list()).length, 1);
  });

  test("the global budget holds under concurrent internal reservations at the test-only cap", async () => {
    const results = await Promise.all(Array.from({ length: 30 }, (_, index) => {
      const wallet = `wallet-budget-${String(index).padStart(3, "0")}`;
      return reserveFaucetClaim(reservation({
        store: smallCapStore,
        config: smallCapConfig,
        wallet,
        idempotencyKey: `atomic-budget-key-${String(index).padStart(6, "0")}`,
        access: async () => ({ ok: true, reason: null, userId: `did:privy:budget-${index}`, wallet }),
      }));
    }));
    assert.equal(results.filter((item) => item.kind === "reserved").length,
      SMALL_CAP_CLAIM_POLICY.globalMaxClaims);
    assert.ok(results.filter((item) => item.kind === "denied").every((item) =>
      item.kind === "denied" && item.reason === "global-budget"));
    assert.equal((await store.list()).length, SMALL_CAP_CLAIM_POLICY.globalMaxClaims);
  });

  test("a retry with the same key but a different identity is denied, never inserted", async () => {
    const key = "atomic-key-000000008";
    assert.equal((await reserveFaucetClaim(reservation({ idempotencyKey: key }))).kind, "reserved");
    assert.deepEqual(await reserveFaucetClaim(reservation({
      idempotencyKey: key,
      wallet: walletB,
      access: async () => ({ ok: true, reason: null, userId: userB, wallet: walletB }),
    })), { kind: "denied", reason: "idempotency-key-conflict" });
    assert.equal((await store.list()).length, 1);
  });

  test("a database failure rolls back and reports unavailable without leaking SQL details", async () => {
    await sql.unsafe(
      "CREATE FUNCTION debro_test_fail_reserve() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RAISE EXCEPTION ''injected failure''; END'",
    );
    await sql.unsafe(
      "CREATE TRIGGER debro_test_fail_reserve_claims BEFORE INSERT ON debro_direct.faucet_claims FOR EACH ROW EXECUTE FUNCTION debro_test_fail_reserve()",
    );
    let result: FaucetReservationResult;
    try {
      result = await reserveFaucetClaim(reservation({ idempotencyKey: "atomic-key-000000006" }));
    } finally {
      await sql.unsafe("DROP TRIGGER debro_test_fail_reserve_claims ON debro_direct.faucet_claims");
      await sql.unsafe("DROP FUNCTION debro_test_fail_reserve()");
    }
    assert.deepEqual(result, { kind: "unavailable", reason: "claim-store-unavailable" });
    assert.doesNotMatch(JSON.stringify(result), /injected failure|PL\/pgSQL|constraint/u);
    assert.equal((await store.list()).length, 0, "failed transaction left no claim");
    assert.equal((await reserveFaucetClaim(reservation({
      idempotencyKey: "atomic-key-000000006",
    }))).kind, "reserved", "lock was released after rollback");
  });

  test("a missing singleton lock row blocks reservation and changes no record", async () => {
    await sql.unsafe("DELETE FROM debro_direct.faucet_claim_lock WHERE id = 1");
    try {
      assert.deepEqual(await reserveFaucetClaim(reservation()), {
        kind: "unavailable", reason: "claim-store-unavailable",
      });
    } finally {
      await sql.unsafe("INSERT INTO debro_direct.faucet_claim_lock (id) VALUES (1)");
    }
    assert.equal((await store.list()).length, 0);
  });

  test("caller-supplied time never overrides the store clock", async () => {
    const key = "atomic-key-000000009";
    const year = 365 * 24 * 3_600_000;
    const result = await reserveFaucetClaim(reservation({
      idempotencyKey: key, now: () => base + year,
    }));
    assert.equal(result.kind, "reserved");
    assert.equal((await store.find(key))?.createdAt, base);
  });
});
