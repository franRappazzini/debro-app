import postgres, { type Sql, type TransactionSql } from "postgres";
import type { createSolanaRpc } from "@solana/kit";
import { walletNetworks } from "../portfolio/networks.mts";
import { assertCanarySchema, openCanaryStorage } from "./canary-storage.mts";

const database = "neondb";
const runtime = "debro_development_transactions";
const market = "debro_development_market";
const schema = "debro_transactions";

// Mirrors the runtime write columns in db/development-transactions/prepare.sql.
const journalGrants = {
  canary_environment: { table: ["SELECT"] },
  canary_legacy_provenance: { table: ["SELECT"] },
  canary_reviews: { table: ["SELECT", "INSERT"] },
  canary_approval_seals: { table: ["SELECT", "INSERT"] },
  canary_finalized_receipts: { table: ["SELECT", "INSERT"] },
  canary_lifecycle_evidence: { table: [] },
  intents: {
    table: ["SELECT", "INSERT"],
    update: ["status", "reservation", "updated_at_ms", "reconciliation", "submission_at_ms", "attempt_id",
      "signer_slots", "signature", "provider_outcome", "settled_day"],
  },
  canary_recovery: { table: ["SELECT", "INSERT"], update: ["revision", "progress"] },
  jupiter_managed_orders: {
    table: ["SELECT", "INSERT"],
    update: ["status", "order_error", "updated_at_ms", "output_atoms", "minimum_output_atoms", "provider_request_id",
      "transaction", "last_valid_block_height", "provider_expires_at_ms", "economics", "display", "commitment",
      "approved_at_ms", "message_commitment", "submission_id", "submission_at_ms", "signature", "execute_result"],
  },
} satisfies Record<string, { table: string[]; update?: string[] }>;
const quota = "jupiter_main_quota";
const expectedTables = [...Object.keys(journalGrants), quota].sort();

function grant(role: string, relation: string, column: string, privilege: string) {
  return { role, relation, column, privilege, grantable: false };
}

const expectedGrants = [
  ...Object.entries(journalGrants).flatMap(([relation, acl]) => [
    ...acl.table.map(privilege => grant(runtime, relation, "", privilege)),
    ...("update" in acl ? acl.update.map(column => grant(runtime, relation, column, "UPDATE")) : []),
  ]),
  ...["scope", "state"].flatMap(column => ["SELECT", "INSERT"].map(privilege => grant(market, quota, column, privilege))),
  grant(market, quota, "state", "UPDATE"),
];

type Environment = Readonly<Record<string, string | undefined>>;

export function developmentTransactionDatabaseOptions(env: Environment) {
  const validPreview = env.VERCEL === "1" && env.VERCEL_ENV === "preview" &&
    (env.VERCEL_TARGET_ENV === undefined || env.VERCEL_TARGET_ENV === "preview") &&
    env.VERCEL_GIT_PROVIDER === "github" && env.VERCEL_GIT_COMMIT_REF === "development" &&
    env.VERCEL_GIT_REPO_OWNER?.toLowerCase() === "franrappazzini" && env.VERCEL_GIT_REPO_SLUG === "debro-app";
  const pin = env.DEBRO_DEV_EXPECTED_POOLED_HOST;
  const value = env.DEBRO_DEVELOPMENT_TRANSACTION_DATABASE_URL;
  if (!validPreview || env.NODE_TLS_REJECT_UNAUTHORIZED === "0" || !pin || !value || value.trim() !== value ||
      pin === env.DEBRO_DEV_EXPECTED_DIRECT_HOST) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "postgresql:" || url.host !== pin || !/^[a-z0-9.-]+$/u.test(url.hostname) ||
        url.pathname !== "/" + database || url.hash || decodeURIComponent(url.username) !== runtime || !url.password) return null;
    const options = new Map(url.searchParams);
    if (options.size !== [...url.searchParams].length || [...options].some(([key, setting]) =>
      !(key === "sslmode" && ["require", "verify-full"].includes(setting) ||
        key === "channel_binding" && setting === "require"))) return null;
    // Use explicit driver fields so the URL cannot override TLS, auth or routing.
    return { host: url.hostname, port: Number(url.port || 5432), database, user: runtime,
      password: decodeURIComponent(url.password), ssl: { rejectUnauthorized: true, servername: url.hostname },
      max: 2, prepare: false, connect_timeout: 6, idle_timeout: 20, debug: false as const, onnotice: () => {} };
  } catch {
    return null;
  }
}

async function assertRoleGrants(query: TransactionSql) {
  const [access] = await query`
    WITH roles AS (
      SELECT oid, rolname FROM pg_roles
      WHERE rolname IN (${runtime}, ${market})
    ), relations AS (
      SELECT c.* FROM pg_class c JOIN pg_namespace ns ON ns.oid = c.relnamespace
      WHERE ns.nspname NOT IN ('information_schema', 'pg_catalog') AND ns.nspname !~ '^pg_(toast|temp)'
        AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
    ), actual AS (
      SELECT COALESCE(r.rolname::text, 'PUBLIC') AS role, c.relname::text AS relation, ''::text AS "column",
        acl.privilege_type AS privilege, acl.is_grantable AS grantable
      FROM relations c CROSS JOIN LATERAL aclexplode(c.relacl) acl
      LEFT JOIN roles r ON r.oid = acl.grantee
      WHERE acl.grantee = 0 OR r.oid IS NOT NULL
      UNION ALL
      SELECT COALESCE(r.rolname::text, 'PUBLIC'), c.relname::text, a.attname::text, acl.privilege_type, acl.is_grantable
      FROM relations c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
      CROSS JOIN LATERAL aclexplode(a.attacl) acl LEFT JOIN roles r ON r.oid = acl.grantee
      WHERE acl.grantee = 0 OR r.oid IS NOT NULL
    ), expected AS (
      SELECT * FROM jsonb_to_recordset(${query.json(expectedGrants)}::jsonb)
        AS acl(role text, relation text, "column" text, privilege text, grantable boolean)
    )
    SELECT
      current_database() = ${database} AND current_user = ${runtime} AND session_user = ${runtime} AS identity_ok,
      (SELECT count(*) = 2 AND bool_and(rolcanlogin AND
        NOT (rolsuper OR rolinherit OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls)
        AND NOT EXISTS (SELECT 1 FROM pg_auth_members WHERE member = pg_roles.oid)
        AND has_database_privilege(pg_roles.oid, current_database(), 'CONNECT')
        AND NOT has_database_privilege(pg_roles.oid, current_database(), 'CREATE,TEMP,CONNECT WITH GRANT OPTION')
        AND NOT EXISTS (SELECT 1 FROM pg_namespace WHERE has_schema_privilege(pg_roles.oid, pg_namespace.oid, 'CREATE'))
        AND has_schema_privilege(pg_roles.oid, to_regnamespace(${schema}), 'USAGE')
        AND NOT has_schema_privilege(pg_roles.oid, to_regnamespace(${schema}), 'USAGE WITH GRANT OPTION'))
        FROM pg_roles JOIN roles USING (oid)) AS roles_ok,
      to_regnamespace('debro_edgar') IS NULL
        AND (SELECT array_agg(relname::text ORDER BY relname::text COLLATE "C")
          FROM relations WHERE relnamespace = to_regnamespace(${schema}) AND relkind = 'r'
            AND relpersistence = 'p' AND NOT relispartition AND NOT relrowsecurity AND NOT relhasrules)
            = ${expectedTables}::text[]
        AND NOT EXISTS (SELECT 1 FROM relations WHERE relnamespace <> to_regnamespace(${schema})
          OR relkind <> 'r' OR relowner IN (SELECT oid FROM roles)) AS inventory_ok,
      NOT EXISTS (SELECT * FROM actual EXCEPT SELECT * FROM expected)
        AND NOT EXISTS (SELECT * FROM expected EXCEPT SELECT * FROM actual)
        AND NOT EXISTS (
          SELECT 1 FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace CROSS JOIN roles r
          WHERE p.prosecdef AND ns.nspname NOT IN ('pg_catalog', 'information_schema')
            AND has_schema_privilege(r.oid, ns.oid, 'USAGE') AND has_function_privilege(r.oid, p.oid, 'EXECUTE')
        ) AS grants_ok
  `;
  if (!access?.identity_ok) throw new Error("development-transaction-database-identity");
  if (!access.roles_ok || !access.inventory_ok || !access.grants_ok) {
    throw new Error("development-transaction-database-grants");
  }
}

async function assertEnrollmentAndConstraints(query: TransactionSql, appId: string) {
  const [state] = await query`
    SELECT (SELECT count(*) = 1 AND bool_and(id = 'development' AND genesis = ${walletNetworks.mainnet.genesis}
      AND privy_app_id = ${appId}) FROM debro_transactions.canary_environment) AS enrolled,
      (
        SELECT count(*) = 6 FROM pg_constraint c JOIN (VALUES
          ('canary_environment', 'development_environment_id', 'CHECK (id = ''development''::text)'),
          ('canary_environment', 'canary_environment_genesis_check', 'CHECK (genesis = ' ||
            quote_literal(${walletNetworks.mainnet.genesis}::text) || '::text)'),
          ('canary_reviews', 'development_review_identity',
            'CHECK (format = ''current-v2''::text AND NOT (payload ->> ''environment''::text) IS DISTINCT FROM environment' ||
            ' AND NOT (payload ->> ''network''::text) IS DISTINCT FROM ''mainnet''::text)'),
          ('intents', 'development_intent_requires_review', 'CHECK (canary_policy IS NOT NULL)'),
          ('jupiter_managed_orders', 'development_managed_order_environment', 'CHECK (environment = ''development''::text)'),
          ('jupiter_managed_orders', 'development_managed_order_enrollment',
            'FOREIGN KEY (environment) REFERENCES debro_transactions.canary_environment(id)')
        ) AS required(relation, constraint_name, definition)
        ON c.conrelid = to_regclass(${schema} || '.' || required.relation)
          AND c.conname = required.constraint_name AND c.convalidated
          AND pg_get_constraintdef(c.oid, true) = required.definition
      ) AND (
        SELECT count(*) = 2 FROM pg_trigger t JOIN (VALUES
          ('canary_intent_consent_provenance', 'canary_require_consent_provenance'),
          ('canary_intent_finalized_receipt', 'canary_require_finalized_receipt')
        ) AS required(trigger_name, function_name)
        ON t.tgname = required.trigger_name
          AND t.tgfoid = to_regprocedure(${schema} || '.' || required.function_name || '()')
        WHERE t.tgrelid = 'debro_transactions.intents'::regclass
          AND t.tgconstraint <> 0 AND t.tgtype = 21 AND t.tgdeferrable AND t.tginitdeferred AND t.tgenabled = 'O'
      ) AS constraints_ok
  `;
  if (!state?.enrolled) throw new Error("development-transaction-database-enrollment");
  if (!state.constraints_ok) throw new Error("development-transaction-database-schema");
  await assertCanarySchema(query, true, "development");
}

/** Read-only post-migration check. The quota-only attestation has its own stricter inventory. */
export async function assertDevelopmentTransactionDatabase(sql: Sql, appId: string) {
  await sql.begin("read only", async query => {
    await query`SET LOCAL statement_timeout = '2000ms'`;
    await query`SET LOCAL search_path = pg_catalog`;
    await assertRoleGrants(query);
    await assertEnrollmentAndConstraints(query, appId);
  });
}

/** Call only after verifying the authorized Development runtime, Privy and RPC. */
export async function openDevelopmentTransactionStorage(env: Environment, appId: string, rpc: ReturnType<typeof createSolanaRpc>) {
  const options = developmentTransactionDatabaseOptions(env);
  if (!options || !appId || appId !== env.DEBRO_DEVELOPMENT_PRIVY_APP_ID) {
    throw new Error("development-transaction-database-configuration");
  }
  const sql = postgres(options);
  try {
    await assertDevelopmentTransactionDatabase(sql, appId);
    return { sql, storage: await openCanaryStorage(sql, appId, Date.now, rpc, "development") };
  } catch {
    await sql.end({ timeout: 1 }).catch(() => {});
    throw new Error("development-transaction-database-unavailable");
  }
}

/** Invoke only from the separately authorized private, exact-revision verification context. */
export async function attestDevelopmentTransactionStorage(
  env: Environment, appId: string, pooledHost: string, signal?: AbortSignal,
) {
  const options = developmentTransactionDatabaseOptions(env);
  if (!options || pooledHost !== env.DEBRO_DEV_EXPECTED_POOLED_HOST ||
      !appId || appId !== env.DEBRO_DEVELOPMENT_PRIVY_APP_ID) return "configuration-mismatch";
  if (signal?.aborted) return "unverified";
  const sql = postgres({ ...options, max: 1 });
  const abort = () => { void sql.end({ timeout: 0 }).catch(() => {}); };
  signal?.addEventListener("abort", abort, { once: true });
  try {
    await assertDevelopmentTransactionDatabase(sql, appId);
    return "verified";
  } catch {
    return "unverified";
  } finally {
    signal?.removeEventListener("abort", abort);
    await sql.end({ timeout: signal?.aborted ? 0 : 1 }).catch(() => {});
  }
}
