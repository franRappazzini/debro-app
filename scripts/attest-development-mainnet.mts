import { createHash } from "node:crypto";
import { PrivyClient } from "@privy-io/node";
import postgres from "postgres";
import { walletNetworks } from "../lib/portfolio/networks.mts";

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

export async function attestQuotaDatabase(options: DatabaseOptions): Promise<DatabaseVerdict> {
  const sql = postgres(options);
  try {
    return await sql.begin("read only", async tx => {
      await tx`SET LOCAL statement_timeout = '1500ms'`;
      const [identity] = await tx`
        SELECT current_database() AS database, current_user AS role, session_user AS login`;
      if (identity?.database !== database || identity.role !== user || identity.login !== user) {
        return "database-identity-mismatch";
      }
      const [permissions] = await tx`
        SELECT rolcanlogin AND NOT (rolsuper OR rolinherit OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls)
            AND NOT EXISTS (SELECT 1 FROM pg_auth_members WHERE member = pg_roles.oid) AS restricted,
          NOT has_database_privilege(current_database(), 'CREATE,TEMP')
            AND NOT EXISTS (SELECT 1 FROM pg_namespace WHERE has_schema_privilege(oid, 'CREATE')) AS no_ddl,
          COALESCE(has_schema_privilege(to_regnamespace('debro_transactions'), 'USAGE'), false) AS schema_access,
          to_regclass(${quota}) IS NOT NULL AS has_quota
        FROM pg_roles WHERE rolname = current_user`;
      if (!permissions?.restricted || !permissions.no_ddl || !permissions.schema_access || !permissions.has_quota) {
        return "quota-baseline-mismatch";
      }
      const [acl] = await tx`
        SELECT has_column_privilege(${quota}, 'scope', 'SELECT') AND
            has_column_privilege(${quota}, 'scope', 'INSERT') AND
            has_column_privilege(${quota}, 'state', 'SELECT') AND
            has_column_privilege(${quota}, 'state', 'INSERT') AND
            has_column_privilege(${quota}, 'state', 'UPDATE') AS expected,
          NOT has_column_privilege(${quota}, 'scope', 'UPDATE') AND
            NOT has_table_privilege(${quota}, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') AND
            NOT has_any_column_privilege(${quota}, 'REFERENCES') AS extras_denied,
          NOT EXISTS (
            SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
              AND n.nspname !~ '^pg_(toast|temp)'
              AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S') AND c.oid <> to_regclass(${quota})
          ) AS quota_only`;
      return acl?.expected && acl.extras_denied && acl.quota_only ? "verified" : "quota-baseline-mismatch";
    });
  } catch {
    // Driver errors can contain host names and authentication details.
    return "database-unavailable";
  } finally {
    await sql.end({ timeout: 1 });
  }
}

async function rpcGenesis(url: URL) {
  const response = await fetch(url, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(6_000),
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: "genesis", method: "getGenesisHash" }),
  });
  if (!response.ok) return null;
  const result = await response.json();
  return result?.jsonrpc === "2.0" && result.id === "genesis" && !result.error ? result.result : null;
}

async function privyApp(appId: string, appSecret: string) {
  const client = new PrivyClient({
    appId, appSecret, apiUrl: "https://api.privy.io", timeout: 6_000, maxRetries: 0, logLevel: "off",
    fetch: (input, init) => fetch(input, { ...init, redirect: "error" }),
  });
  return (await client.apps().getSettings()).id;
}

export async function attestDevelopmentMainnet(env: Environment, checks = {
  database: attestQuotaDatabase,
  rpcGenesis,
  privyApp,
}) {
  const { DEBRO_ATTEST_EXPECTED_COMMIT: commit, DEBRO_ATTEST_EXPECTED_DEPLOYMENT_ID: deployment,
    DEBRO_ATTEST_EXPECTED_PROJECT_ID: project, DEBRO_ATTEST_EXPECTED_PRIVY_APP_ID: appId,
    DEBRO_ATTEST_EXPECTED_PRIVY_CLIENT_ID: clientId, DEBRO_ATTEST_EXPECTED_WALLET_READS: walletReads,
    DEBRO_DEV_EXPECTED_POOLED_HOST: pooledHost, DEBRO_DEV_EXPECTED_DIRECT_HOST: directHost,
    DEBRO_DEVELOPMENT_PRIVY_APP_SECRET: appSecret, DEBRO_DEVELOPMENT_RPC_URL: rpcUrl } = env;
  if (env.VERCEL !== "1" || env.VERCEL_ENV !== "preview" || env.VERCEL_TARGET_ENV !== "preview" || env.VERCEL_GIT_PROVIDER !== "github" ||
      env.VERCEL_GIT_COMMIT_REF !== "development" || env.VERCEL_GIT_REPO_OWNER !== "franRappazzini" ||
      env.VERCEL_GIT_REPO_SLUG !== "debro-app" || !commit || !/^[a-f0-9]{40}$/u.test(commit) ||
      commit !== env.VERCEL_GIT_COMMIT_SHA || !deployment?.startsWith("dpl_") || deployment !== env.VERCEL_DEPLOYMENT_ID ||
      !project?.startsWith("prj_") || project !== env.VERCEL_PROJECT_ID) return { status: "wrong-deployment" } as const;

  const disabled = (value: string | undefined) => value === undefined || value === "false";
  const walletEnabled = env.DEBRO_DEVELOPMENT_MAINNET_READS_ENABLED;
  if (!(walletReads === "true" && walletEnabled === "true" || walletReads === "false" && disabled(walletEnabled)) ||
      ![env.DEBRO_DEVELOPMENT_TRADING_ENABLED, env.DEBRO_DEVELOPMENT_JUPITER_MARKET_ENABLED,
        env.DEBRO_MAINNET_TRADING_ENABLED, env.NEXT_PUBLIC_DEBRO_CANARY].every(disabled) ||
      env.DEBRO_ENVIRONMENT === "gecko-mainnet" ||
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
  let pooled, direct;
  try {
    pooled = pinnedDevelopmentDatabase(env.DATABASE_URL, pooledHost);
    direct = pinnedDevelopmentDatabase(env.DATABASE_URL_UNPOOLED, directHost);
  } catch {
    return { status: "database-configuration-mismatch" } as const;
  }
  if (!pooled || !direct || pooled.host === direct.host) return { status: "database-configuration-mismatch" } as const;

  const safeCheck = async <T,>(probe: () => Promise<T>, unavailable: T) => {
    try {
      return await probe();
    } catch {
      return unavailable;
    }
  };
  const pool = await safeCheck(() => checks.database(pooled), "database-unavailable");
  const primary = await safeCheck(() => checks.database(direct), "database-unavailable");
  const genesis = await safeCheck(() => checks.rpcGenesis(rpc), null);
  const app = await safeCheck(() => checks.privyApp(appId, appSecret), null);
  const rpcVerdict = genesis === walletNetworks.mainnet.genesis ? "verified" : "mainnet-genesis-unverified";
  const privy = app === appId ? "verified" : "privy-app-unverified";
  return {
    status: pool === "verified" && primary === "verified" && rpcVerdict === "verified" && privy === "verified"
      ? "verified" : "failed",
    pooled: pool, direct: primary, rpc: rpcVerdict, privy,
    walletReads: walletReads === "true" ? "enabled-as-expected" : "disabled-as-expected",
  } as const;
}

if (import.meta.main) {
  const result = await attestDevelopmentMainnet(process.env).catch(() => ({ status: "failed" }));
  console.log(JSON.stringify(result));
  if (result.status !== "verified") process.exitCode = 1;
}
