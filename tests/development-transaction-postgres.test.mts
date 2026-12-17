import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import test from "node:test";
import postgres, { type Sql, type TransactionSql } from "postgres";
import { walletNetworks } from "../lib/portfolio/networks.mts";
import { assertDevelopmentTransactionDatabase, developmentTransactionDatabaseOptions } from "../lib/transactions/development-transaction-storage.mts";
import { verifyDevelopmentMarketRole } from "../lib/transactions/jupiter-postgres-quota.mts";
import { openCanaryStorage } from "../lib/transactions/canary-storage.mts";
import { readInvestmentHistory } from "../lib/transactions/investment-history.mts";
import { migrations, key, fixtureAddress, signatureFor } from "./financial-regression/fixtures.mts";

const socket = process.env.DEBRO_TEST_POSTGRES_SOCKET ?? "";
const sqlFile = (name: string) => readFile(new URL(`../db/${name}.sql`, import.meta.url), "utf8");
const owner = { userId: "fixture-user", wallet: fixtureAddress(6) };
const genesis = walletNetworks.mainnet.genesis;
const id = "ba035cd6-89d4-46c1-a916-a0870ab790a0";
const attemptId = "e29eda7f-493b-4194-bade-20fdf7d12d0b";
const commitment = "a".repeat(64);
const assetMint = key(7);
const day = "2026-12-16";
const input = "18446744073709551615";
const signature = signatureFor(Buffer.from("offline fixture"), 6);
const receipt = {
  kind: "finalized-success", signature, slot: "18446744073709551614",
  inputDebitAtoms: input, outputCreditAtoms: "59", userNetworkLamports: "5000", userSetupLamports: "0",
};

function connect(database = "neondb", username = "debro_fixture") {
  assert.ok(socket.startsWith("/tmp/debro-tx-pg."));
  return postgres({ host: socket, port: 5432, database, username, max: 1, prepare: false, onnotice: () => {} });
}

// Send a single script to the disposable cluster. On errors psql exits and
// closes the failed transaction, so later assertions observe committed state.
function apply(database: string, script: string) {
  assert.ok(socket.startsWith("/tmp/debro-tx-pg."));
  execFileSync("psql", ["-Xq", "-v", "ON_ERROR_STOP=1", "-h", socket, "-p", "5432", "-U", "debro_fixture", "-d", database],
    { input: script, stdio: ["pipe", "pipe", "pipe"] });
}

async function insertOrder(sql: Sql, environment: string, direction = "buy") {
  return sql`
    INSERT INTO debro_transactions.jupiter_managed_orders (
      id, environment, user_id, session_id, wallet, idempotency_key, asset_id, asset_mint, asset_decimals,
      quantity_scale, direction, input_mint, output_mint, input_atoms, status, created_at_ms, updated_at_ms
    ) VALUES (
      ${id}, ${environment}, ${owner.userId}, 'fixture-session', ${owner.wallet}, 'fixture-order', 'fixture-asset',
      ${assetMint}, 8, '{"numerator":"1","denominator":"100000000"}', ${direction}, ${walletNetworks.mainnet.usdcMint},
      ${assetMint}, ${input}, 'ordering', 10, 10
    )`;
}

test("Development transaction URL is bound to the pinned Preview role, with verified TLS", () => {
  const env = {
    VERCEL: "1", VERCEL_ENV: "preview", VERCEL_TARGET_ENV: "preview", VERCEL_GIT_PROVIDER: "github",
    VERCEL_GIT_COMMIT_REF: "development", VERCEL_GIT_REPO_OWNER: "franRappazzini", VERCEL_GIT_REPO_SLUG: "debro-app",
    DEBRO_DEV_EXPECTED_POOLED_HOST: "fixture-pooler.example", DEBRO_DEV_EXPECTED_DIRECT_HOST: "fixture.example",
    DEBRO_DEVELOPMENT_TRANSACTION_DATABASE_URL:
      "postgresql://debro_development_transactions:fixture@fixture-pooler.example/neondb?sslmode=require",
  };
  const options = developmentTransactionDatabaseOptions(env);
  assert.deepEqual(options?.ssl, { rejectUnauthorized: true, servername: "fixture-pooler.example" });
  assert.equal(options?.prepare, false);
  for (const changed of [{ VERCEL_GIT_COMMIT_REF: "gecko-mainnet" }, { VERCEL_TARGET_ENV: "production" },
    { VERCEL_GIT_REPO_SLUG: "other-app" }, { NODE_TLS_REJECT_UNAUTHORIZED: "0" },
    { DEBRO_DEV_EXPECTED_POOLED_HOST: "other-pooler.example" },
    { DEBRO_DEV_EXPECTED_DIRECT_HOST: "fixture-pooler.example" },
    { DEBRO_DEVELOPMENT_TRANSACTION_DATABASE_URL: undefined },
  ]) assert.equal(developmentTransactionDatabaseOptions({ ...env, ...changed }), null);
  for (const url of [
    env.DEBRO_DEVELOPMENT_TRANSACTION_DATABASE_URL.replace("sslmode=require", "sslmode=disable"),
    env.DEBRO_DEVELOPMENT_TRANSACTION_DATABASE_URL + "&sslmode=verify-full",
    env.DEBRO_DEVELOPMENT_TRANSACTION_DATABASE_URL + "&hostaddr=127.0.0.1",
    env.DEBRO_DEVELOPMENT_TRANSACTION_DATABASE_URL.replace("/neondb", "/otherdb"),
    env.DEBRO_DEVELOPMENT_TRANSACTION_DATABASE_URL.replace("debro_development_transactions", "debro_development_market"),
  ]) assert.equal(developmentTransactionDatabaseOptions({ ...env, DEBRO_DEVELOPMENT_TRANSACTION_DATABASE_URL: url }), null);
});

test("Development journal bootstrap and recovery on disposable PostgreSQL", { skip: !socket }, async (t) => {
  const bootstrap = execFileSync(process.execPath, ["scripts/prepare-development-transaction-sql.mjs"], { encoding: "utf8" });
  const postgresAdmin = connect("postgres");
  await postgresAdmin`CREATE DATABASE neondb`;
  let admin = connect();
  let runtime: Sql | undefined;
  let market: Sql | undefined;
  try {
    await admin`CREATE ROLE debro_development_market LOGIN NOINHERIT`;
    await admin`REVOKE TEMP ON DATABASE neondb FROM PUBLIC`;
    await admin`CREATE SCHEMA debro_transactions`;
    apply("neondb", await sqlFile("migrations/0007_jupiter_main_quota"));
    await admin`GRANT USAGE ON SCHEMA debro_transactions TO debro_development_market`;
    await admin`GRANT SELECT (scope, state), INSERT (scope, state), UPDATE (state)
      ON debro_transactions.jupiter_main_quota TO debro_development_market`;
    market = connect("neondb", "debro_development_market");
    await assert.rejects(assertDevelopmentTransactionDatabase(market, "fixture-development"),
      /development-transaction-database-identity/u);
    await market`INSERT INTO debro_transactions.jupiter_main_quota VALUES ('fixture-allocation', '{"requests":[12]}')`;

    await t.test("overbroad grants fail atomically, then the exact baseline keeps quota and prepares transactions", async () => {
      await admin`GRANT DELETE ON debro_transactions.jupiter_main_quota TO debro_development_market`;
      assert.throws(() => apply("neondb", bootstrap), /unexpected Development market privileges/u);
      await admin`REVOKE DELETE ON debro_transactions.jupiter_main_quota FROM debro_development_market`;

      // This defect is only observable after the historical schemas and role
      // have been created inside the transaction.
      await admin`ALTER DEFAULT PRIVILEGES GRANT SELECT ON TABLES TO debro_development_market`;
      assert.throws(() => apply("neondb", bootstrap), /unexpected Development transaction grants/u);
      await admin`ALTER DEFAULT PRIVILEGES REVOKE SELECT ON TABLES FROM debro_development_market`;
      const [failed] = await admin`SELECT to_regclass('debro_transactions.intents') AS intents,
        to_regrole('debro_development_transactions') AS role`;
      assert.deepEqual({ ...failed }, { intents: null, role: null });

      apply("neondb", bootstrap);
      assert.throws(() => apply("neondb", bootstrap), /unexpected Development quota-only baseline/u);
      const [state] = await market!`SELECT state FROM debro_transactions.jupiter_main_quota WHERE scope = 'fixture-allocation'`;
      assert.deepEqual(state.state, { requests: [12] });
      const [empty] = await admin`SELECT (SELECT count(*) FROM debro_transactions.canary_environment) AS enrollments,
        (SELECT count(*) FROM debro_transactions.intents) AS intents, to_regnamespace('debro_edgar') AS edgar,
        (SELECT rolcanlogin FROM pg_roles WHERE rolname = 'debro_development_transactions') AS login`;
      assert.deepEqual({ ...empty }, { enrollments: "0", intents: "0", edgar: null, login: false });
    });

    await t.test("enrollment binds Development and Mainnet; roles have separate effective access", async () => {
      await assert.rejects(insertOrder(admin, "development"), { code: "23503" });
      await assert.rejects(admin`INSERT INTO debro_transactions.canary_environment VALUES ('gecko-mainnet', ${genesis}, 'fixture')`, { code: "23514" });
      await assert.rejects(admin`INSERT INTO debro_transactions.canary_environment VALUES ('development', 'wrong-genesis', 'fixture')`, { code: "23514" });
      await admin`ALTER ROLE debro_development_transactions LOGIN`;
      runtime = connect("neondb", "debro_development_transactions");
      await assert.rejects(assertDevelopmentTransactionDatabase(runtime, "fixture-development"),
        /development-transaction-database-enrollment/u);
      await admin`INSERT INTO debro_transactions.canary_environment VALUES ('development', ${genesis}, 'fixture-development')`;
      await assert.rejects(openCanaryStorage(admin, "fixture-development"), /unverified-canary-database/u);
      await assert.rejects(assertDevelopmentTransactionDatabase(runtime, "other-privy-app"),
        /development-transaction-database-enrollment/u);
      await assert.rejects(assertDevelopmentTransactionDatabase(admin, "fixture-development"),
        /development-transaction-database-identity/u);
      await assertDevelopmentTransactionDatabase(runtime, "fixture-development");
      assert.equal(await verifyDevelopmentMarketRole(market!), true);
      assert.equal(await verifyDevelopmentMarketRole(runtime), false);
      const wrongDatabase = connect("debro_execution_fixture", "debro_development_transactions");
      try {
        await assert.rejects(assertDevelopmentTransactionDatabase(wrongDatabase, "fixture-development"),
          /development-transaction-database-identity/u);
      } finally {
        await wrongDatabase.end();
      }

      await admin`GRANT debro_development_market TO debro_development_transactions`;
      await assert.rejects(assertDevelopmentTransactionDatabase(runtime, "fixture-development"),
        /development-transaction-database-grants/u);
      await admin`REVOKE debro_development_market FROM debro_development_transactions`;
      await admin`GRANT UPDATE (commitment) ON debro_transactions.canary_approval_seals TO debro_development_transactions`;
      await assert.rejects(assertDevelopmentTransactionDatabase(runtime, "fixture-development"),
        /development-transaction-database-grants/u);
      await admin`REVOKE UPDATE (commitment) ON debro_transactions.canary_approval_seals FROM debro_development_transactions`;
      await admin`GRANT SELECT (id) ON debro_transactions.intents TO debro_development_market`;
      assert.equal(await verifyDevelopmentMarketRole(market!), false);
      await assert.rejects(assertDevelopmentTransactionDatabase(runtime, "fixture-development"),
        /development-transaction-database-grants/u);
      await admin`REVOKE SELECT (id) ON debro_transactions.intents FROM debro_development_market`;
      await admin`ALTER TABLE debro_transactions.intents DISABLE TRIGGER canary_intent_finalized_receipt`;
      await assert.rejects(assertDevelopmentTransactionDatabase(runtime, "fixture-development"),
        /development-transaction-database-schema/u);
      await admin`ALTER TABLE debro_transactions.intents ENABLE TRIGGER canary_intent_finalized_receipt`;
      await admin`ALTER TABLE debro_transactions.intents DROP CONSTRAINT development_intent_requires_review,
        ADD CONSTRAINT development_intent_requires_review CHECK (true)`;
      await assert.rejects(assertDevelopmentTransactionDatabase(runtime, "fixture-development"),
        /development-transaction-database-schema/u);
      await admin`ALTER TABLE debro_transactions.intents DROP CONSTRAINT development_intent_requires_review,
        ADD CONSTRAINT development_intent_requires_review CHECK (canary_policy IS NOT NULL)`;
      await admin`CREATE FUNCTION debro_transactions.fixture_definer() RETURNS integer
        LANGUAGE sql SECURITY DEFINER AS 'SELECT 1'`;
      await assert.rejects(assertDevelopmentTransactionDatabase(runtime, "fixture-development"),
        /development-transaction-database-grants/u);
      await admin`DROP FUNCTION debro_transactions.fixture_definer()`;
      await assertDevelopmentTransactionDatabase(runtime, "fixture-development");
      const storage = await openCanaryStorage(runtime, "fixture-development", Date.now, undefined, "development");
      await assert.rejects(storage.heldAtoms({ environment: "gecko-mainnet", network: "mainnet", account: key(8), observedAt: 1 }),
        /wrong-reservation-environment/u);
      await assert.rejects(insertOrder(runtime, "gecko-mainnet"), { code: "23514" });
      await assert.rejects(runtime`SELECT * FROM debro_transactions.jupiter_main_quota`, { code: "42501" });
      await assert.rejects(market!`SELECT * FROM debro_transactions.intents`, { code: "42501" });
      await assert.rejects(runtime`UPDATE debro_transactions.canary_environment SET privy_app_id = 'other'`, { code: "42501" });
      await assert.rejects(runtime`CREATE TABLE debro_transactions.extra (id integer)`, { code: "42501" });
      await assert.rejects(runtime`CREATE TEMP TABLE extra (id integer)`, { code: "42501" });
      await assert.rejects(runtime`TRUNCATE debro_transactions.canary_finalized_receipts`, { code: "42501" });
      await assert.rejects(runtime`UPDATE debro_transactions.canary_legacy_provenance SET imported_by = 'fixture'`, { code: "42501" });
      await insertOrder(runtime, "development");
      await assert.rejects(insertOrder(runtime, "development", "sell"), { code: "23505" });
      await assert.rejects(runtime`UPDATE debro_transactions.jupiter_managed_orders SET input_atoms = '2'`, { code: "42501" });
    });

    await t.test("exact atoms, a single dispatch claim, and retryable finalization survive the journal constraints", async () => {
      const sql = runtime!;
      const sessionId = "fixture-session";
      const review = { environment: "development", network: "mainnet" };
      const bounds = {
        terms: {
          operationId: id, userId: owner.userId, wallet: owner.wallet, network: "mainnet", inputAtoms: input,
          messageCommitment: commitment, providerRequestId: "fixture-provider", profile: "managed-swap-v0",
        },
      };
      await assert.rejects(sql`INSERT INTO debro_transactions.canary_reviews
        (id, environment, user_id, session_id, wallet, idempotency_key, expires_at_ms, commitment, payload)
        VALUES (${id}, 'development', ${owner.userId}, ${sessionId}, ${owner.wallet}, 'fixture-review', 20, ${commitment},
          '{"environment":"gecko-mainnet","network":"mainnet"}')`, { code: "23514" });
      await sql`INSERT INTO debro_transactions.canary_reviews
        (id, environment, user_id, session_id, wallet, idempotency_key, expires_at_ms, commitment, payload)
        VALUES (${id}, 'development', ${owner.userId}, ${sessionId}, ${owner.wallet}, 'fixture-review', 20, ${commitment}, ${sql.json(review)})`;
      const insert = (query: Sql | TransactionSql) => query`
        INSERT INTO debro_transactions.intents (id, user_id, wallet, network, idempotency_key, provider_request_id,
          payload_hash, message_commitment, account_commitment, effect_commitment, bounds, status, created_at_ms, updated_at_ms,
          expires_at_ms, reserved_day, reservation, approval, spend_atoms, spend_account, canary_policy, canary_review_id)
        VALUES (${id}, ${owner.userId}, ${owner.wallet}, 'mainnet', ${id}, 'fixture-provider', ${commitment}, ${commitment},
          ${commitment}, ${commitment}, '{}', 'prepared', 10, 10, 20, ${day}, 'held', ${query.json(bounds)},
          ${input}, ${key(8)}, 'fixture-development-policy', ${id})`;
      await assert.rejects(insert(sql), /canary-approval-seal-required/u);
      await sql.begin(async tx => {
        await insert(tx);
        await tx`INSERT INTO debro_transactions.canary_approval_seals
          (environment, review_id, intent_id, commitment, projection, projection_commitment, message_commitment,
            effect_commitment, sealed_at_ms)
          VALUES ('development', ${id}, ${id}, ${commitment}, ${tx.json({ userId: owner.userId, wallet: owner.wallet,
            network: "mainnet", leg: { kind: "direct" }, direction: "buy", inputMint: walletNetworks.mainnet.usdcMint,
            outputMint: assetMint })}, ${commitment}, ${commitment}, ${commitment}, 10)`;
      });
      await assert.rejects(insert(sql), { code: "23505" });
      await assert.rejects(sql`UPDATE debro_transactions.canary_approval_seals SET commitment = ${commitment}`, { code: "42501" });
      await sql`UPDATE debro_transactions.intents SET status = 'signing' WHERE id = ${id}`;
      const peer = connect("neondb", "debro_development_transactions");
      try {
        const claim = (query: Sql) => query`
          UPDATE debro_transactions.intents SET status = 'pending', updated_at_ms = 11, submission_at_ms = 11,
            attempt_id = ${attemptId}, signature = ${signature}, signer_slots = ${query.json([signature])}
          WHERE id = ${id} AND status = 'signing' AND attempt_id IS NULL RETURNING id`;
        assert.deepEqual((await Promise.all([claim(sql), claim(peer)])).map(result => result.length).sort(), [0, 1]);
      } finally {
        await peer.end();
      }

      const settle = (query: Sql | TransactionSql) => query`
        UPDATE debro_transactions.intents SET status = 'finalized', reservation = 'settled',
          settled_day = ${day}, updated_at_ms = 16, reconciliation = ${query.json(receipt)}
        WHERE id = ${id} AND status = 'pending' AND attempt_id = ${attemptId} RETURNING id`;
      await assert.rejects(settle(sql), /canary-finalized-receipt-required/u);
      const [pending] = await sql`SELECT status, reservation, spend_atoms FROM debro_transactions.intents WHERE id = ${id}`;
      assert.deepEqual({ ...pending }, { status: "pending", reservation: "held", spend_atoms: input });
      await sql.begin(async tx => {
        assert.equal((await settle(tx)).length, 1);
        await tx`INSERT INTO debro_transactions.canary_finalized_receipts
          (environment, operation_id, attempt_id, signature, slot, state, input_debit, output_credit,
            user_network_lamports, user_setup_lamports, reconciliation, recorded_at_ms)
          VALUES ('development', ${id}, ${attemptId}, ${signature}, ${receipt.slot}, 'finalized-success',
            ${input}, ${receipt.outputCreditAtoms}, '5000', '0', ${tx.json(receipt)}, 16)`;
      });
      assert.equal((await settle(sql)).length, 0);
      const storage = await openCanaryStorage(sql, "fixture-development", Date.now, undefined, "development");
      const own = await storage.investmentHistory(owner, null, null);
      assert.equal(await storage.latestFinalizedSlot(owner.wallet), BigInt(receipt.slot));
      assert.equal(own.trades[0]?.investment.usdc, "18446744073709.551615");
      assert.equal(own.trades[0]?.investment.signature, signature);
      assert.deepEqual((await readInvestmentHistory(sql, { ...owner, userId: "another" }, null, null, "development")).trades, []);
      assert.deepEqual((await readInvestmentHistory(sql, owner, null, null)).trades, []);
    });

    await t.test("rollback closes new login and leaves exact durable evidence and quota admission", async () => {
      await runtime?.end();
      runtime = undefined;
      apply("neondb", await sqlFile("development-transactions/disable-login"));
      const denied = connect("neondb", "debro_development_transactions");
      try {
        await assert.rejects(denied`SELECT 1`, { code: "28000" });
      } finally { await denied.end(); }
      const [stored] = await admin`SELECT (SELECT count(*) FROM debro_transactions.canary_approval_seals) AS seals,
        (SELECT count(*) FROM debro_transactions.canary_finalized_receipts) AS receipts,
        (SELECT status FROM debro_transactions.intents WHERE id = ${id}) AS state`;
      assert.deepEqual({ ...stored }, { seals: "1", receipts: "1", state: "finalized" });
      assert.equal((await market!`SELECT scope FROM debro_transactions.jupiter_main_quota`).length, 1);
    });

    await t.test("a separate full canary schema refuses the Development bootstrap and keeps its enrollment", async () => {
      await market?.end();
      market = undefined;
      await admin.end();
      await postgresAdmin`DROP DATABASE neondb`;
      await postgresAdmin`DROP ROLE debro_development_transactions`;
      await postgresAdmin`CREATE DATABASE neondb`;
      admin = connect();
      const names = [...migrations.slice(0, -1), "0009_edgar_snapshots", "0010_edgar_refresh_passes", migrations.at(-1)!];
      for (const name of names) apply("neondb", await sqlFile(`migrations/${name}`));
      await admin`INSERT INTO debro_transactions.canary_environment VALUES ('gecko-mainnet', ${genesis}, 'fixture-canary')`;
      assert.throws(() => apply("neondb", bootstrap), /unexpected Development quota-only baseline/u);
      const disableLogin = await sqlFile("development-transactions/disable-login");
      assert.throws(() => apply("neondb", disableLogin), /unexpected Development transaction database/u);
      await assert.rejects(insertOrder(admin, "development"), { code: "23514" });
      await insertOrder(admin, "gecko-mainnet");
      const storage = await openCanaryStorage(admin, "fixture-canary");
      assert.equal(await storage.latestFinalizedSlot(owner.wallet), null);
      const [row] = await admin`SELECT id FROM debro_transactions.canary_environment`;
      assert.equal(row.id, "gecko-mainnet");
    });
  } finally {
    await runtime?.end();
    await market?.end();
    await admin.end();
    await postgresAdmin.end();
  }
});
