# Development Preview market quota persistence

[#312](https://github.com/franRappazzini/debro-app/issues/312) prepares the database contract and Owner verification for a future Jupiter indicative-data cutover. The current Development web application needs no database for its CoinGecko path. The runtime database, role and privileges for the deployed Preview remain unverified. Run the procedure below only under separate Owner authorization.

The Owner subsequently confirmed that `preview/development` already has `neondb`, schema `debro_transactions`, migration 0007 and the restricted quota role. Treat the creation steps below as historical setup and disposable reproduction. Follow the [Development Mainnet contract](development-mainnet.md) for transition and approvals. Transaction persistence and its runtime role are separate from this quota-only baseline.

## Current consumers

Inventory at development `37a90fd4247334df87333c4b3a440b276f694711`.

| Path | Database selection and purpose |
| --- | --- |
| [Market provider](../lib/market-data/server.ts) and [Jupiter market adapter](../lib/market-data/jupiter/server.ts) | CoinGecko uses an instance-local cache. The inactive Jupiter adapter takes a coordinator supplied by its caller and opens no database. |
| [PostgreSQL quota store](../lib/transactions/jupiter-postgres-quota.mts) | Takes an explicit SQL client and scope. It locks a row, inserts it if missing, and updates only `state`. State contains timestamps, anonymous leases and bucket headroom. |
| [Mainnet canary](../lib/transactions/canary-runtime.ts) and [environment guard](../lib/transactions/mainnet-canary.mts) | The canary owns independent identity, network, trading and durable journal configuration. It requires the gecko-mainnet Preview and its dedicated `DEBRO_CANARY_DATABASE_URL`. Development is ineligible even with generic database variables or an accidentally enabled canary flag. |
| [EDGAR reader](../lib/edgar/snapshots/server.ts) and [ingest, audit and refresh scripts](../scripts) | [EDGAR configuration](../lib/edgar/snapshots/config.mts) selects only the canary database under its existing environment/network configuration. In ordinary Development it returns unavailable. The scripts are outside the Development quota scope. |

Development's Jupiter market preparation requires only the existing namespace and [0007_jupiter_main_quota.sql](../db/migrations/0007_jupiter_main_quota.sql). Start from an empty Development database and create the namespace directly. Migrations 0001–0006, 0008 and 0011 are for the transaction journal, readiness, trading lifecycle, provenance and managed orders. Migrations 0009–0010 are for EDGAR. The market observation cache is in memory and needs no persistence migration. Keep wallet data, financial records and history outside this database.

## Metadata and runtime identity

- The Owner reports explicit Preview/`development` assignments for `DATABASE_URL` and `DATABASE_URL_UNPOOLED` and disabled automatic Neon branching for Preview and Production. Vercel branch-specific variables take precedence over shared Preview variables of the same name. Scope metadata by itself cannot prove where a deployed URL points. Check the assignments in the Vercel dashboard with values hidden. [Vercel environment variables](https://vercel.com/docs/environment-variables)
- A read-only Neon metadata check on 2026-12-16 found distinct computes for `main`, `preview/development`, and `preview/gecko-mainnet`. `preview/development` is a child of `main`, with PostgreSQL 18 and the `neondb` database owned by `neondb_owner`. Neon returned no non-system tables or views for that Development database. The check also returned an additional `preview/codex/mobile-integration` branch, outside this work. No credential or Vercel variable value was retrieved. Branch metadata and an empty table listing still leave effective deployment credentials, grants, and isolation unverified.
- For a later activation, independently obtain the approved Development pooled and direct endpoint names from Neon branch and compute metadata. Check that both map to the same intended Development compute and that neither maps to a release or canary compute. Use the pooled endpoint for bounded serverless connections and the direct endpoint for migrations in the Owner's workstation session. Confirm pooled availability and connectivity as part of runtime attestation. [Neon connection pooling](https://neon.com/docs/connect/connection-pooling)
- Scope the two runtime URLs to Preview/`development` with the same dedicated role below. `DATABASE_URL_UNPOOLED` is checked for isolation, never used as a runtime fallback. Keep the administrative connection out of Vercel. Obtain the endpoint expectations from the control plane independently of the runtime URLs. A database name and role may coincide across branches, so the host check is required before a connection is attempted.
- A future activation must positively require `VERCEL_ENV=preview` and `VERCEL_GIT_COMMIT_REF=development`, pin the approved pooled host, database and role, verify TLS, and check server-reported identity before creating the quota coordinator. Missing configuration, inherited generic Preview URLs that target another endpoint, or failed verification leave optional market transport unavailable. Never fall back to unpooled, canary, libpq defaults, or a different environment. Missing or disabled Vercel system variables fail the same way. [Vercel system variables](https://vercel.com/docs/environment-variables/system-environment-variables)
- Coordinate all instances sharing the same provider allocation through one verified store and scope. Development must have an independently verified provider allocation before its separate database can enforce that allocation. A separate key or separate database alone does not establish independent capacity. Keep provider traffic disabled if organization quota would be split across independent stores.

## Owner preparation for the isolated database

Use an Owner-controlled direct session on the approved `preview/development` compute, with TLS server verification, `psql -X -v ON_ERROR_STOP=1` and credentials from the approved secret mechanism. Confirm the endpoint from the control plane before connecting. The following plan assumes the current empty `neondb`, a fresh role and schema, and the standard PostgreSQL `PUBLIC` temporary-table grant. The preflight stops on a different starting state. If it stops, review the existing ACLs and objects before making any changes.

```sql
BEGIN;
DO $$
BEGIN
  IF current_database() <> 'neondb'
    OR to_regnamespace('debro_transactions') IS NOT NULL
    OR EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'debro_development_market')
    OR EXISTS (
      SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
        AND n.nspname !~ '^pg_(toast|temp)'
        AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
    )
    OR NOT EXISTS (
      SELECT 1 FROM pg_database d,
        LATERAL aclexplode(COALESCE(d.datacl, acldefault('d', d.datdba))) acl
      WHERE d.datname = current_database() AND acl.grantee = 0
        AND acl.privilege_type = 'TEMPORARY' AND acl.grantor = d.datdba
    )
  THEN RAISE EXCEPTION 'unexpected Development database baseline';
  END IF;
END
$$;
CREATE SCHEMA debro_transactions;
CREATE ROLE debro_development_market NOLOGIN NOINHERIT;
REVOKE TEMPORARY ON DATABASE neondb FROM PUBLIC;
COMMIT;
```

Apply the committed 0007 migration in the same pinned direct session with `\i db/migrations/0007_jupiter_main_quota.sql` from the repository root. Then narrow permissions to the columns used by the store.

```sql
BEGIN;
REVOKE ALL ON SCHEMA debro_transactions FROM PUBLIC;
REVOKE ALL ON TABLE debro_transactions.jupiter_main_quota FROM PUBLIC;
GRANT CONNECT ON DATABASE neondb TO debro_development_market;
GRANT USAGE ON SCHEMA debro_transactions TO debro_development_market;
GRANT SELECT (scope, state), INSERT (scope, state), UPDATE (state)
  ON debro_transactions.jupiter_main_quota TO debro_development_market;
COMMIT;
```

Use Neon's documented restricted-role password workflow. Set a generated throwaway password while the role remains `NOLOGIN` in the private `psql` session. Reset the password for that existing role through the Neon control plane on the Development branch, then store the replacement only in the scoped Development runtime secrets. Enable `LOGIN` only after the replacement and grants are in place. Do not create the role via the console or API, which gives default roles elevated membership. Do not include real passwords in SQL history, GitHub or logs. [Neon restricted roles](https://neon.com/docs/manage/roles#create-a-restricted-role-without-exposing-its-password)

## Owner-only read-only runtime diagnostic

The following one-off uses the existing driver. Run in the exact Development Preview's server-side context under Owner control. The deployed application has no diagnostic route. If the environment cannot run a private one-off in that context, keep activation blocked until an approved server-side check is available. A workstation connection cannot establish the deployed runtime's identity.

Supply `DEBRO_DEV_EXPECTED_POOLED_HOST` and `DEBRO_DEV_EXPECTED_DIRECT_HOST` independently from Neon metadata as exact host values, with an explicit port only if the assigned URL uses one. Each URL is checked before either network connection. Credentials stay in the process environment. Use the diagnostic with `postgres` installed, for example with a private Node module in the repository's execution context. A Neon connection URI can include `sslmode=require` and `channel_binding=require`. This diagnostic extracts the pinned authority and credentials explicitly and uses TLS hostname and certificate verification. It does not read logs, table rows, or wallet data.

```js
import postgres from "postgres";

const env = process.env;
const role = "debro_development_market";
const database = "neondb";

function endpoint(variable, expectedHost) {
  if (!expectedHost || !env[variable]) return null;
  try {
    const url = new URL(env[variable]);
    if (url.protocol !== "postgresql:" || url.host !== expectedHost || url.hash ||
        decodeURIComponent(url.username) !== role || url.pathname !== `/${database}` || !url.password) return null;
    return {
      host: url.hostname, port: Number(url.port || 5432), database, user: role,
      password: decodeURIComponent(url.password),
      ssl: { rejectUnauthorized: true }, prepare: false, max: 1, connect_timeout: 6,
      debug: false, onnotice: () => {},
    };
  } catch {
    return null;
  }
}

async function check(options) {
  const sql = postgres(options);
  try {
    return await sql.begin("read only", async tx => {
      await tx`SET LOCAL statement_timeout = '1500ms'`;
      const [identity] = await tx`
        SELECT current_database() AS database, current_user AS role, session_user AS login`;
      if (identity.database !== database || identity.role !== role || identity.login !== role) return "identity_mismatch";

      const [row] = await tx`
        SELECT rolcanlogin AND NOT (rolsuper OR rolinherit OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls)
            AND NOT EXISTS (SELECT 1 FROM pg_auth_members WHERE member = pg_roles.oid) AS restricted,
          NOT has_database_privilege(current_database(), 'CREATE,TEMP')
            AND NOT EXISTS (SELECT 1 FROM pg_namespace WHERE has_schema_privilege(oid, 'CREATE'))
            AS no_ddl
        FROM pg_roles WHERE rolname = current_user`;
      const [schema] = await tx`
        SELECT COALESCE(has_schema_privilege(to_regnamespace('debro_transactions'), 'USAGE'), false) AS allowed`;
      if (!row?.restricted || !row.no_ddl || !schema.allowed) return "privilege_or_schema_mismatch";
      const [{quota}] = await tx`SELECT to_regclass('debro_transactions.jupiter_main_quota') AS quota`;
      if (!quota) return "privilege_or_schema_mismatch";

      const [acl] = await tx`
        SELECT has_column_privilege(${quota}, 'scope', 'SELECT') AND
            has_column_privilege(${quota}, 'scope', 'INSERT') AND
            has_column_privilege(${quota}, 'state', 'SELECT') AND
            has_column_privilege(${quota}, 'state', 'INSERT') AND
            has_column_privilege(${quota}, 'state', 'UPDATE') AS quota_access,
          NOT has_column_privilege(${quota}, 'scope', 'UPDATE') AND
            NOT has_table_privilege(${quota}, 'DELETE,TRUNCATE,TRIGGER') AS quota_extras_denied,
          NOT EXISTS (
            SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
              AND n.nspname !~ '^pg_(toast|temp)'
              AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
              AND c.oid <> to_regclass('debro_transactions.jupiter_main_quota')
          ) AS quota_only`;
      return acl.quota_access && acl.quota_extras_denied && acl.quota_only ? "verified" : "privilege_or_schema_mismatch";
    });
  } catch {
    return "database_unavailable";
  } finally {
    await sql.end({ timeout: 1 });
  }
}

let result;
if (env.VERCEL_ENV !== "preview" || env.VERCEL_GIT_COMMIT_REF !== "development") {
  result = { status: "wrong_environment" };
} else {
  const pooled = endpoint("DATABASE_URL", env.DEBRO_DEV_EXPECTED_POOLED_HOST);
  const direct = endpoint("DATABASE_URL_UNPOOLED", env.DEBRO_DEV_EXPECTED_DIRECT_HOST);
  result = pooled && direct
    ? { pooled: await check(pooled), direct: await check(direct) }
    : { status: "configuration_mismatch" };
}
console.log(JSON.stringify(result));
if (result.pooled !== "verified" || result.direct !== "verified") process.exitCode = 1;
```

A passing result is `{"pooled":"verified","direct":"verified"}`. Save only the verdicts and deployment ID/commit in GitHub. After both connections pass, confirm the role has no release/canary membership or grants from a separate Owner-side control-plane review. The local ACL tests exercise mutating operations against disposable PostgreSQL. Runtime attestation uses only read-only queries. Verify the isolated Development Privy app and dedicated Mainnet RPC genesis for the intended profile. Require separate authorization, provider entitlement and an enforceable organization quota strategy before live market requests.

## Rollback

Keep or restore the CoinGecko selection first and drain the optional market path. On the verified Development direct connection the Owner can disable new sessions and revoke quota access from existing connections. Stop callers and drain remaining sessions. The script restores the original Development `PUBLIC` temporary privilege established by preflight. It preserves the quota table and its state, including any outstanding cooldown. Keep all release/canary databases untouched.

```sql
BEGIN;
ALTER ROLE debro_development_market NOLOGIN;
REVOKE SELECT (scope, state), INSERT (scope, state), UPDATE (state)
  ON debro_transactions.jupiter_main_quota FROM debro_development_market;
REVOKE USAGE ON SCHEMA debro_transactions FROM debro_development_market;
REVOKE CONNECT ON DATABASE neondb FROM debro_development_market;
GRANT TEMPORARY ON DATABASE neondb TO PUBLIC;
COMMIT;
```

Remove only the activation-specific Development secret bindings after confirming shutdown. Existing generic Preview variables may remain configured but cannot authorize the future adapter. Do not re-enable it until endpoint, role, schema, effective grants and provider allocation are reverified.

## Disposable verification

The setup, unchanged 0007 migration, grants, diagnostic and rollback were exercised on a fresh local PostgreSQL 18.7 cluster with a fixture TLS certificate and an actual restricted role. Two separate connections shared the fixture quota row. Of six concurrent optional admissions at a capacity of five, four passed and the fifth slot remained available for interactive work. A fixture 429 on one connection deferred admission on the other.

As the quota role, PostgreSQL denied changing the scope, deleting and truncating quota rows, altering the quota table, creating objects in the quota schema or `public`, creating a schema or temporary table, and selecting or inserting rows in a synthetic financial table. The read-only probe rejected a wrong target, absent variables, a mis-scoped URL, bad TLS trust, excess permissions, an unexpected extra table, and a server-reported identity different from the connection login. The actual canary configuration rejected activation on Development and the EDGAR selector returned no database. A repeated setup failed its preflight. Rollback disabled the fixture role's login and preserved both quota rows.

The probe exercised both variable paths against the disposable cluster. Hosted pooler behavior, effective deployment credentials, hosted grants and production resource separation require the Owner-side attestation above.
