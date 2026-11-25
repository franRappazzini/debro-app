import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  createFaucetSql,
  FAUCET_DATABASE_URL_ENV,
  parseFaucetDatabaseUrl,
  resolveFaucetDatabaseUrl,
} from "../lib/debro-direct/faucet/database-config.mts";
import { createPostgresClaimStore } from "../lib/debro-direct/faucet/durable-store-core.mts";
import { evaluateFaucetEnv } from "../lib/debro-direct/faucet/gates.mts";

// The scheme is assembled so this test file never contains a connection string.
const scheme = ["postgres", ":"].join("") + "//";
function dbUrl(over: Partial<{
  host: string; port: string; database: string; user: string; password: string; sslmode: string;
}> = {}): string {
  const user = over.user ?? "faucet_test";
  const password = over.password ?? "local-test-only";
  const host = over.host ?? "127.0.0.1";
  const port = over.port ?? "1";
  const database = over.database ?? "debro_faucet_test";
  const ssl = over.sslmode === undefined ? "" : `?sslmode=${over.sslmode}`;
  return `${scheme}${user}:${password}@${host}:${port}/${database}${ssl}`;
}

const source = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("missing or invalid faucet database configuration fails closed", () => {
  assert.throws(() => resolveFaucetDatabaseUrl({}), /is required/u);
  for (const value of ["", "   ", undefined]) {
    assert.throws(() => resolveFaucetDatabaseUrl({ [FAUCET_DATABASE_URL_ENV]: value }), /is required/u);
  }
  const invalid = [
    dbUrl().replace("postgres", "mysql"),
    `${scheme}faucet_test@localhost/debro_faucet_test`,
    `${scheme}:pass@127.0.0.1:5432/debro_faucet_test`,
    `${scheme}user@127.0.0.1:5432/debro_faucet_test`,
    dbUrl({ database: "" }),
    dbUrl({ port: "abc" }),
    dbUrl({ port: "70000" }),
  ];
  for (const value of invalid) {
    assert.throws(() => resolveFaucetDatabaseUrl({ [FAUCET_DATABASE_URL_ENV]: value }),
      /Invalid DEBRO_DIRECT_FAUCET_DATABASE_URL/u, value);
  }
  assert.throws(() => parseFaucetDatabaseUrl("not a url"), /not a valid URL/u);
});

test("TLS is mandatory off loopback and validation never echoes the URL", () => {
  assert.throws(() => createFaucetSql(dbUrl({ host: "db.example.invalid", sslmode: "disable" })),
    /TLS is required/u);
  assert.throws(() => createFaucetSql(dbUrl({ host: "db.example.invalid", sslmode: "prefer" })),
    /unsupported sslmode/u);
  const secretUrl = dbUrl({ host: "db.example.invalid", password: "must-not-appear-in-logs" });
  let leaked = "";
  try {
    createFaucetSql(secretUrl);
  } catch (error) {
    leaked = (error as Error).message;
  }
  assert.doesNotMatch(leaked, /must-not-appear-in-logs|@/u);
  // A secure remote URL and an explicitly insecure loopback URL are accepted.
  assert.doesNotThrow(() => createFaucetSql(dbUrl({ host: "db.example.invalid", sslmode: "require" })));
  assert.doesNotThrow(() => createFaucetSql(dbUrl({ sslmode: "disable" })));
});

test("the connection uses only the dedicated server-only variable", () => {
  const config = source("lib/debro-direct/faucet/database-config.mts");
  assert.match(config, /DEBRO_DIRECT_FAUCET_DATABASE_URL/u);
  assert.doesNotMatch(config, /NEXT_PUBLIC_|POSTGRES_URL|\bDATABASE_URL\b(?!.*DEBRO_DIRECT)/u);
  const serverConfig = source("lib/debro-direct/faucet/database.mts");
  assert.match(serverConfig, /import "server-only"/u);
  assert.match(serverConfig, /process\.env/u);
  const durable = source("lib/debro-direct/faucet/durable-store.mts");
  assert.match(durable, /import "server-only"/u);
  const route = source("app/api/debro-direct/faucet/claim/route.ts");
  assert.doesNotMatch(route, /durable-store|database\.mts|getFaucetSql/u);
  const envExample = source(".env.example");
  assert.match(envExample, /DEBRO_DIRECT_FAUCET_DATABASE_URL=/u);
  assert.doesNotMatch(envExample, /NEXT_PUBLIC_DEBRO_DIRECT_FAUCET/u);
});

test("migration is additive, idempotent and scoped to the faucet ledger", () => {
  const sql = source("db/migrations/0001_debro_direct_faucet.sql");
  assert.match(sql, /CREATE SCHEMA IF NOT EXISTS debro_direct/u);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS debro_direct\.faucet_claims/u);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS debro_direct\.faucet_claim_lock/u);
  for (const column of ["idempotency_key text PRIMARY KEY", "privy_user_id text NOT NULL",
    "wallet_address text NOT NULL", "status text NOT NULL", "transaction_signature text",
    "created_at timestamptz NOT NULL", "updated_at timestamptz NOT NULL"]) {
    assert.ok(sql.includes(column), `missing column: ${column}`);
  }
  assert.match(sql, /CHECK \(status IN \('pending', 'confirmed', 'failed'\)\)/u);
  for (const index of ["faucet_claims_wallet_created_idx", "faucet_claims_user_created_idx",
    "faucet_claims_status_created_idx"]) {
    assert.match(sql, new RegExp(`CREATE INDEX IF NOT EXISTS ${index}`, "u"));
  }
  assert.match(sql, /WHERE NOT EXISTS/u, "lock row must be seeded idempotently");
  const statements = sql.replace(/--[^\n]*/gu, "");
  assert.doesNotMatch(statements, /\b(DROP|DELETE|TRUNCATE|ALTER|UPDATE)\b/u);
  assert.equal(statements.match(/CREATE TABLE/gu)?.length, 2, "no unrelated tables");
});

test("no connection string or credentials appear in tracked source or docs", () => {
  const roots = ["app", "lib", "db", "docs", "scripts", "tests", ".github"];
  const files: string[] = [];
  const walk = (path: string): void => {
    for (const entry of readdirSync(path)) {
      const full = join(path, entry);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.(mts|ts|tsx|mjs|js|json|md|yml|sql|example)$/u.test(entry)) files.push(full);
    }
  };
  for (const root of roots) walk(new URL(`../${root}`, import.meta.url).pathname);
  for (const name of ["README.md", "AGENTS.md", ".env.example"]) {
    files.push(new URL(`../${name}`, import.meta.url).pathname);
  }
  for (const file of files) {
    const body = readFileSync(file, "utf8");
    assert.doesNotMatch(body, /postgres(?:ql)?:\/\//iu, file);
  }
});

test("public faucet stays disabled after adding the durable store", () => {
  assert.deepEqual(evaluateFaucetEnv({
    DEBRO_DIRECT_FAUCET_ENABLED: "1",
    DEBRO_DIRECT_FAUCET_OWNER_APPROVED: "owner-approved-h3d-devnet",
    DEBRO_DIRECT_FAUCET_DISTRIBUTOR_ADDRESS: "F32MTtH3AUvN3tkC4ubCFqzzNiYUbp2vw2ZdWmJ8RRVf",
  }), { ok: false, reason: "claim-store-unavailable" });
  const route = source("app/api/debro-direct/faucet/claim/route.ts");
  assert.match(route, /store: null/u);
  const service = source("lib/debro-direct/faucet/service.mts");
  assert.match(service, /distribution-not-activated/u);
});

test("connection failure fails closed with no in-memory fallback", async () => {
  const sql = createFaucetSql(dbUrl({ port: "1" }), { max: 1, connectTimeout: 1 });
  const store = createPostgresClaimStore(sql);
  const request = {
    wallet: "F32MTtH3AUvN3tkC4ubCFqzzNiYUbp2vw2ZdWmJ8RRVf",
    userId: "did:privy:synthetic-a",
    idempotencyKey: "failure-key-abcdef123456",
    now: 1_800_000_000_000,
  };
  await assert.rejects(store.list());
  await assert.rejects(store.reserve(request));
  const core = source("lib/debro-direct/faucet/durable-store-core.mts");
  assert.doesNotMatch(core, /new Map|createTestClaimStore|catch \(error\) \{[\s\S]*return \[\]/u);
  await sql.end({ timeout: 1 }).catch(() => {});
});
