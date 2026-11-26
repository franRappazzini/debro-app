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
} from "../lib/debro-direct/faucet/durable-store-core.mts";
import {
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
const migration = readFileSync(
  new URL("../db/migrations/0001_debro_direct_faucet.sql", import.meta.url),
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
    await sql.unsafe(migration);
    store = createPostgresClaimStore(sql, DEFAULT_CLAIM_POLICY, () => base);
    smallCapStore = createPostgresClaimStore(sql, SMALL_CAP_CLAIM_POLICY, () => base);
  });

  beforeEach(async () => {
    await sql.unsafe("TRUNCATE debro_direct.faucet_claims");
  });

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
    await sql.unsafe(migration);
    await sql.unsafe(migration);
    assert.deepEqual((await store.list()).map((row) => row.idempotencyKey), [req().idempotencyKey]);
    const locks = await sql`SELECT id FROM debro_direct.faucet_claim_lock`;
    assert.equal(locks.length, 1);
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

    await sql.unsafe("TRUNCATE debro_direct.faucet_claims");
    const shortPolicy: ClaimPolicy = { ...DEFAULT_CLAIM_POLICY, cooldownMs: 60_000 };
    const capped = createPostgresClaimStore(sql, shortPolicy, () => base);
    await seed([
      { key: "wallet-key-00000001", wallet: walletA, user: userA, createdAt: base - 3_600_000 },
      { key: "wallet-key-00000002", wallet: walletA, user: userA, createdAt: base - 3_600_000 },
    ]);
    assert.deepEqual(await capped.reserve(req()), { kind: "denied", reason: "wallet-limit" });

    await sql.unsafe("TRUNCATE debro_direct.faucet_claims");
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
    await seed(Array.from({ length: SMALL_CAP_CLAIM_POLICY.globalMaxClaims }, (_, index) => ({
      key: `global-key-${String(index).padStart(7, "0")}`,
      wallet: `global-wallet-${index}`,
      user: `did:privy:global-${index}`,
      createdAt: base - 25 * 3_600_000,
      status: index % 2 === 0 ? "pending" : "confirmed",
      signature: index % 2 === 0 ? null : `sig-global-${String(index).padStart(7, "0")}`,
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
    const locks = await sql`SELECT id FROM debro_direct.faucet_claim_lock`;
    assert.deepEqual(locks.map((row) => row.id), [1]);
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
