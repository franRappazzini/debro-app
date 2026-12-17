import { createHash } from "node:crypto";
import { PrivyClient } from "@privy-io/node";
import postgres from "postgres";
import { walletNetworks } from "../portfolio/networks.mts";
import { attestDevelopmentTransactionStorage, developmentTransactionDatabaseOptions } from "../transactions/development-transaction-storage.mts";
import { verifyDevelopmentMarketRole } from "../transactions/jupiter-postgres-quota.mts";

const database = "neondb";
const user = "debro_development_market";
const quota = "debro_transactions.jupiter_main_quota";

type Environment = Readonly<Record<string, string | undefined>>;
type DatabaseVerdict = "verified" | "database-unavailable" | "database-identity-mismatch" | "quota-baseline-mismatch";

export function pinnedDevelopmentDatabase(value: string | undefined, pin: string | undefined) {
  const url = value && URL.parse(value);
  if (!url || !pin || url.protocol !== "postgresql:" || url.host !== pin || url.hash ||
      !/^[a-z0-9.-]+$/u.test(url.hostname) || url.pathname !== `/${database}` ||
      decodeURIComponent(url.username) !== user || !url.password) return null;
  const options = new Map(url.searchParams);
  if (options.size !== [...url.searchParams].length || [...options].some(([key, setting]) =>
    !(key === "sslmode" && ["require", "verify-full"].includes(setting) ||
      key === "channel_binding" && setting === "require"))) return null;
  // Parse the approved authority explicitly. URL query options cannot downgrade TLS,
  // alter endpoint routing or inject settings into the server session.
  return {
    host: url.hostname, port: Number(url.port || 5432), database, user,
    password: decodeURIComponent(url.password),
    ssl: { rejectUnauthorized: true, servername: url.hostname },
    prepare: false, max: 1, connect_timeout: 6, debug: false as const, onnotice: () => {},
  };
}

type DatabaseOptions = NonNullable<ReturnType<typeof pinnedDevelopmentDatabase>>;
export type AttestationStorage = "quota-only" | "split-role";

async function attestMarketDatabase(options: DatabaseOptions, signal?: AbortSignal): Promise<DatabaseVerdict> {
  if (signal?.aborted) return "database-unavailable";
  const sql = postgres(options);
  const abort = () => { void sql.end({ timeout: 0 }).catch(() => {}); };
  signal?.addEventListener("abort", abort, { once: true });
  try {
    return await verifyDevelopmentMarketRole(sql) ? "verified" : "quota-baseline-mismatch";
  } catch {
    return "database-unavailable";
  } finally {
    signal?.removeEventListener("abort", abort);
    await sql.end({ timeout: signal?.aborted ? 0 : 1 }).catch(() => {});
  }
}

export async function attestQuotaDatabase(options: DatabaseOptions, signal?: AbortSignal): Promise<DatabaseVerdict> {
  if (signal?.aborted) return "database-unavailable";
  const sql = postgres(options);
  const abort = () => { void sql.end({ timeout: 0 }).catch(() => {}); };
  signal?.addEventListener("abort", abort, { once: true });
  try {
    return await sql.begin("read only", async tx => {
      await tx`SET LOCAL statement_timeout = '1500ms'`;
      await tx`SET LOCAL search_path = pg_catalog`;
      const [identity] = await tx`
        SELECT current_database() AS database, current_user AS role, session_user AS login`;
      if (identity?.database !== database || identity.role !== user || identity.login !== user) {
        return "database-identity-mismatch";
      }
      const [permissions] = await tx`
        SELECT rolcanlogin AND NOT (rolsuper OR rolinherit OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls)
            AND NOT EXISTS (SELECT 1 FROM pg_auth_members WHERE member = pg_roles.oid) AS restricted,
          NOT has_database_privilege(current_database(), 'CREATE,TEMP')
            AND NOT has_database_privilege(current_database(), 'CONNECT WITH GRANT OPTION')
            AND NOT EXISTS (SELECT 1 FROM pg_namespace WHERE has_schema_privilege(oid, 'CREATE')) AS restricted_database,
          COALESCE(has_schema_privilege(to_regnamespace('debro_transactions'), 'USAGE') AND
            NOT has_schema_privilege(to_regnamespace('debro_transactions'), 'USAGE WITH GRANT OPTION'), false) AS schema_access
        FROM pg_roles WHERE rolname = current_user`;
      if (!permissions?.restricted || !permissions.restricted_database || !permissions.schema_access) {
        return "quota-baseline-mismatch";
      }
      // ACL catalogs include privileges added by the database version, including
      // PG17+ MAINTAIN, without asking older servers to parse that privilege name.
      const [baseline] = await tx`
        WITH quota_columns AS (
          SELECT attnum, attname, atttypid, attnotnull, attacl, atthasdef, attidentity, attgenerated
          FROM pg_attribute
          WHERE attrelid = to_regclass(${quota}) AND attnum > 0 AND NOT attisdropped
        ), column_grants AS (
          SELECT col.attname, acl.grantee, acl.privilege_type, acl.is_grantable,
            (col.attname, acl.privilege_type) IN (('scope', 'SELECT'), ('scope', 'INSERT'),
              ('state', 'SELECT'), ('state', 'INSERT'), ('state', 'UPDATE')) AS allowed
          FROM quota_columns col CROSS JOIN LATERAL aclexplode(col.attacl) acl
        )
        SELECT c.relkind = 'r' AND c.relpersistence = 'p' AND NOT c.relispartition
            AND NOT c.relrowsecurity AND NOT c.relforcerowsecurity AND NOT c.relhasrules
            AND (SELECT array_agg(attname::text || ':' || atttypid::regtype::text ||
              CASE WHEN attnotnull AND NOT atthasdef AND attidentity = '' AND attgenerated = '' THEN '' ELSE '?' END
              ORDER BY attname) FROM quota_columns) = ARRAY['scope:text', 'state:jsonb']
            -- The upsert needs an immediate primary key and no other index
            -- that could reject a valid state. PostgreSQL 18 records NOT NULL
            -- in pg_constraint as well as in pg_attribute.
            AND (SELECT count(*) = 1 AND bool_and(
              indisprimary AND indisvalid AND indisready AND indisunique AND indimmediate
                AND indnatts = 1 AND pg_get_indexdef(indexrelid, 1, false) = 'scope')
              FROM pg_index WHERE indrelid = c.oid)
            AND NOT EXISTS (
              SELECT 1 FROM pg_constraint constraint_row WHERE conrelid = c.oid
                AND NOT (convalidated AND NOT condeferrable AND (
                  contype = 'p' OR contype = 'n' AND EXISTS (
                    SELECT 1 FROM quota_columns col
                    WHERE col.attnotnull AND constraint_row.conkey = ARRAY[col.attnum]
                  )
                ))
            )
            AND NOT EXISTS (SELECT 1 FROM pg_inherits WHERE inhrelid = c.oid OR inhparent = c.oid)
            AND NOT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = c.oid)
            AND NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = c.oid) AS shape,
          c.relowner <> r.oid
            AND (SELECT count(DISTINCT (attname, privilege_type)) FROM column_grants
              WHERE grantee = r.oid AND allowed AND NOT is_grantable) = 5
            AND NOT EXISTS (SELECT 1 FROM column_grants
              WHERE grantee = 0 OR grantee = r.oid AND (is_grantable OR NOT allowed))
            AND NOT EXISTS (SELECT 1 FROM aclexplode(c.relacl) acl WHERE acl.grantee IN (0, r.oid)) AS restricted_acl,
          to_regnamespace('debro_edgar') IS NULL AND NOT EXISTS (
            SELECT 1 FROM pg_class other JOIN pg_namespace n ON n.oid = other.relnamespace
            WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
              AND n.nspname !~ '^pg_(toast|temp)'
              AND other.relkind IN ('r', 'p', 'v', 'm', 'f', 'S') AND other.oid <> c.oid
          ) AS quota_only
        FROM pg_class c JOIN pg_roles r ON r.rolname = current_user
        WHERE c.oid = to_regclass(${quota})`;
      return baseline?.shape && baseline.restricted_acl && baseline.quota_only ? "verified" : "quota-baseline-mismatch";
    });
  } catch {
    // Driver errors can contain host names and authentication details.
    return "database-unavailable";
  } finally {
    await sql.end({ timeout: signal?.aborted ? 0 : 1 });
    signal?.removeEventListener("abort", abort);
  }
}

async function rpcGenesis(url: URL, signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(6_000);
  const response = await fetch(url, {
    method: "POST", redirect: "error", signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: "genesis", method: "getGenesisHash" }),
  });
  if (!response.ok) return null;
  const result = await response.json();
  return result?.jsonrpc === "2.0" && result.id === "genesis" && !result.error ? result.result : null;
}

async function privyApp(appId: string, appSecret: string, signal?: AbortSignal) {
  const client = new PrivyClient({
    appId, appSecret, apiUrl: "https://api.privy.io", timeout: 6_000, maxRetries: 0, logLevel: "off",
    fetch: (input, init) => fetch(input, { ...init, redirect: "error",
      signal: signal && init?.signal ? AbortSignal.any([signal, init.signal]) : signal ?? init?.signal,
    }),
  });
  return (await client.apps().getSettings()).id;
}

const defaultChecks = { database: attestQuotaDatabase, rpcGenesis, privyApp };
type Checks = typeof defaultChecks & {
  marketDatabase?: typeof attestMarketDatabase;
  transactionDatabase?: typeof attestDevelopmentTransactionStorage;
};

export async function attestDevelopmentMainnet(
  env: Environment, checks: Checks = defaultChecks, signal?: AbortSignal, storage: AttestationStorage = "quota-only",
) {
  const { DEBRO_ATTEST_EXPECTED_COMMIT: commit, DEBRO_ATTEST_EXPECTED_DEPLOYMENT_ID: deployment,
    DEBRO_ATTEST_EXPECTED_PROJECT_ID: project, DEBRO_ATTEST_EXPECTED_PRIVY_APP_ID: appId,
    DEBRO_ATTEST_EXPECTED_PRIVY_CLIENT_ID: clientId, DEBRO_ATTEST_EXPECTED_WALLET_READS: walletReads,
    DEBRO_DEV_EXPECTED_POOLED_HOST: pooledHost, DEBRO_DEV_EXPECTED_DIRECT_HOST: directHost,
    DEBRO_DEVELOPMENT_PRIVY_APP_SECRET: appSecret, DEBRO_DEVELOPMENT_RPC_URL: rpcUrl } = env;
  if (env.VERCEL !== "1" || env.VERCEL_ENV !== "preview" || env.VERCEL_TARGET_ENV !== "preview" || env.VERCEL_GIT_PROVIDER !== "github" ||
      env.VERCEL_GIT_COMMIT_REF !== "development" || env.VERCEL_GIT_REPO_OWNER?.toLowerCase() !== "franrappazzini" ||
      env.VERCEL_GIT_REPO_SLUG !== "debro-app" || !commit || !/^[a-f0-9]{40}$/u.test(commit) ||
      commit !== env.VERCEL_GIT_COMMIT_SHA || !deployment?.startsWith("dpl_") || deployment !== env.VERCEL_DEPLOYMENT_ID ||
      !project?.startsWith("prj_") || project !== env.VERCEL_PROJECT_ID) return { status: "wrong-deployment" } as const;

  const disabled = (value: string | undefined) => value === undefined || value === "false";
  const walletEnabled = env.DEBRO_DEVELOPMENT_MAINNET_READS_ENABLED;
  if (!(walletReads === "true" && walletEnabled === "true" || walletReads === "false" && disabled(walletEnabled)) ||
      ![env.DEBRO_DEVELOPMENT_TRADING_ENABLED, env.DEBRO_DEVELOPMENT_JUPITER_MARKET_ENABLED,
        env.DEBRO_MAINNET_TRADING_ENABLED, env.NEXT_PUBLIC_DEBRO_CANARY].every(disabled) ||
      env.DEBRO_ENVIRONMENT === "gecko-mainnet" ||
      (storage === "split-role" && env.DEBRO_ENVIRONMENT !== undefined) ||
      Object.keys(env).some(key => key.startsWith("DEBRO_CANARY_") && !!env[key])) {
    return { status: "capability-mismatch" } as const;
  }
  if (!appId || !clientId || !appSecret?.trim() || env.NEXT_PUBLIC_PRIVY_APP_ID !== appId ||
      env.DEBRO_DEVELOPMENT_PRIVY_APP_ID !== appId || env.NEXT_PUBLIC_PRIVY_CLIENT_ID !== clientId ||
      env.DEBRO_DEVELOPMENT_PRIVY_CLIENT_ID !== clientId) return { status: "privy-configuration-mismatch" } as const;

  const rpc = rpcUrl && URL.parse(rpcUrl);
  const digest = rpc ? createHash("sha256").update(rpc.href).digest("hex") : null;
  if (!rpc || rpc.protocol !== "https:" || rpc.origin === walletNetworks.mainnet.rpcUrl ||
      rpc.origin !== env.DEBRO_ATTEST_EXPECTED_RPC_ORIGIN || rpc.origin !== env.DEBRO_DEVELOPMENT_RPC_ORIGIN ||
      digest !== env.DEBRO_ATTEST_EXPECTED_RPC_URL_SHA256 || digest !== env.DEBRO_DEVELOPMENT_RPC_URL_SHA256 ||
      rpc.username || rpc.password || rpc.hash || env.NODE_TLS_REJECT_UNAUTHORIZED === "0") {
    return { status: "rpc-configuration-mismatch" } as const;
  }
  if (!pooledHost || !directHost) return { status: "database-configuration-mismatch" } as const;
  let pooled, direct;
  try {
    pooled = pinnedDevelopmentDatabase(env.DATABASE_URL, pooledHost);
    direct = pinnedDevelopmentDatabase(env.DATABASE_URL_UNPOOLED, directHost);
  } catch {
    return { status: "database-configuration-mismatch" } as const;
  }
  if (!pooled || !direct || pooled.host === direct.host ||
      (storage === "split-role" && !developmentTransactionDatabaseOptions(env))) {
    return { status: "database-configuration-mismatch" } as const;
  }

  const safeCheck = async <T,>(probe: () => Promise<T>, unavailable: T) => {
    try {
      signal?.throwIfAborted();
      return await probe();
    } catch {
      return unavailable;
    }
  };
  const checkDatabase = storage === "split-role" ? checks.marketDatabase ?? attestMarketDatabase : checks.database;
  const pool = await safeCheck(() => checkDatabase(pooled, signal), "database-unavailable");
  const primary = await safeCheck(() => checkDatabase(direct, signal), "database-unavailable");
  if (storage === "split-role") {
    const checkTransaction = checks.transactionDatabase ?? attestDevelopmentTransactionStorage;
    const transaction = await safeCheck(() => checkTransaction(env, appId, pooledHost, signal), "unverified");
    if (transaction !== "verified") return { status: "failed" } as const;
  }
  const genesis = await safeCheck(() => checks.rpcGenesis(rpc, signal), null);
  const app = await safeCheck(() => checks.privyApp(appId, appSecret, signal), null);
  const rpcVerdict = genesis === walletNetworks.mainnet.genesis ? "verified" : "mainnet-genesis-unverified";
  const privy = app === appId ? "verified" : "privy-app-unverified";
  return {
    status: pool === "verified" && primary === "verified" && rpcVerdict === "verified" && privy === "verified"
      ? "verified" : "failed",
    pooled: pool, direct: primary, rpc: rpcVerdict, privy,
    walletReads: walletReads === "true" ? "enabled-as-expected" : "disabled-as-expected",
  } as const;
}
