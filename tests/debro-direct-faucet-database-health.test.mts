import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  checkFaucetStorage,
} from "../lib/debro-direct/faucet/database-health-core.mts";
import {
  createFaucetSql,
  FAUCET_DATABASE_URL_ENV,
  resolveFaucetDatabaseUrl,
} from "../lib/debro-direct/faucet/database-config.mts";
import { evaluateFaucetEnv } from "../lib/debro-direct/faucet/gates.mts";
import { faucetStatus } from "../lib/debro-direct/faucet/status.mts";

// The scheme is assembled so this file never contains a connection string.
const scheme = ["postgres", ":"].join("") + "//";
function unreachableUrl(): string {
  return `${scheme}faucet_test:local-test-only@127.0.0.1:1/debro_faucet_test?sslmode=disable`;
}

const source = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("missing database configuration is reported unavailable without leaking details", async () => {
  for (const env of [{}, { [FAUCET_DATABASE_URL_ENV]: "" }, { [FAUCET_DATABASE_URL_ENV]: "   " }]) {
    assert.equal(
      await checkFaucetStorage(() => createFaucetSql(resolveFaucetDatabaseUrl(env))),
      "unavailable",
    );
  }
});

test("an unreachable PostgreSQL server is reported unavailable", async () => {
  const sql = createFaucetSql(unreachableUrl(), { max: 1, connectTimeout: 1 });
  try {
    assert.equal(await checkFaucetStorage(() => sql), "unavailable");
  } finally {
    await sql.end({ timeout: 1 }).catch(() => {});
  }
});

test("a query error is collapsed to unavailable with a single attempt", async () => {
  let attempts = 0;
  const status = await checkFaucetStorage(() => {
    attempts += 1;
    throw new Error("connection refused host db.internal user faucet password do-not-leak");
  });
  assert.equal(status, "unavailable");
  assert.equal(attempts, 1, "no unbounded retries");
});

test("the probe is read-only, never selects claim records and never reads the environment", () => {
  const core = source("lib/debro-direct/faucet/database-health-core.mts");
  assert.match(core, /to_regclass\('debro_direct\.faucet_claims'\)/u);
  assert.match(core, /to_regclass\('debro_direct\.faucet_claim_lock'\)/u);
  assert.match(core, /bool_and\(id = 1\)/u);
  // Privilege names appear only as has_table_privilege arguments; no DML/DDL
  // statement may be issued by the probe.
  assert.doesNotMatch(core, /\b(INSERT\s+INTO|UPDATE\s+\S+\s+SET|DELETE\s+FROM|TRUNCATE\s+TABLE|CREATE\s+(TABLE|SCHEMA|INDEX)|ALTER\s+TABLE|DROP\s+(TABLE|SCHEMA)|GRANT\s+\w|REVOKE\s+\w)\b/iu);
  assert.match(core, /has_table_privilege\(/u, "activation checks runtime table privileges");
  assert.match(core, /has_schema_privilege\(/u, "activation checks schema usage");
  assert.doesNotMatch(core, /FROM debro_direct\.faucet_claims/u, "claim rows are never read");
  assert.doesNotMatch(core, /process\.env|postgres\(/u);

  const wrapper = source("lib/debro-direct/faucet/database-health.mts");
  assert.match(wrapper, /import "server-only"/u);
  assert.match(wrapper, /getFaucetSql/u);
  assert.doesNotMatch(wrapper, /process\.env|postgres\(|DISTRIBUTOR|_KEY/u);
});

test("the status response adds storageStatus without exposing credentials or changing fields", () => {
  const route = source("app/api/debro-direct/faucet/status/route.ts");
  assert.match(route, /storageStatus/u);
  assert.match(route, /\.\.\.faucetStatus\(reason\)/u);
  assert.match(route, /"Cache-Control": "no-store"/u);
  assert.doesNotMatch(route, /DATABASE_URL|hostname|password|process\.env|console\./iu);

  const status = faucetStatus("distribution-not-activated");
  assert.deepEqual(Object.keys(status).sort(), ["amounts", "available", "cooldownHours", "reason", "solAmount"]);
  assert.equal(status.available, false);
  assert.equal(status.reason, "distribution-not-activated");
  assert.deepEqual(status.amounts.map((item) => item.amount), ["2", "20"]);
  assert.equal(status.solAmount, "0.05 SOL");
  assert.equal(status.cooldownHours, 24);
  const response = { ...status, storageStatus: "ready" as const };
  assert.doesNotMatch(JSON.stringify(response), /postgres|neon|password|secret|@/iu);
});

test("the public faucet stays disabled and no claim can be reserved", () => {
  assert.deepEqual(evaluateFaucetEnv({
    DEBRO_DIRECT_FAUCET_ENABLED: "1",
    DEBRO_DIRECT_FAUCET_OWNER_APPROVED: "owner-approved-h3d-devnet",
    DEBRO_DIRECT_FAUCET_DISTRIBUTOR_ADDRESS: "fauHuPyafGvU9ghA1Gj94GFGePQmkBERg4ri26TTwAN",
    VERCEL_ENV: "preview",
    VERCEL_GIT_COMMIT_REF: "dev3",
  }), { ok: false, reason: "distribution-not-activated" });
  assert.match(source("lib/debro-direct/faucet/reservation-server.mts"),
    /!signer.*distribution-not-activated/u);
  assert.doesNotMatch(source("app/api/debro-direct/faucet/status/route.ts"), /available:\s*true/u);
});
