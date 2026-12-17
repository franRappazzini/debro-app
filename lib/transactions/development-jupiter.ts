import "server-only";
import { createHash } from "node:crypto";
import postgres from "postgres";
import { pinnedDevelopmentDatabase } from "../../scripts/attest-development-mainnet.mts";
import { developmentJupiterCoordinator, verifyDevelopmentMarketRole } from "./jupiter-postgres-quota.mts";
import { developmentJupiterContext, verifyDevelopmentJupiterApproval, type DevelopmentJupiterUse } from "./jupiter-preview-policy.mts";

const accessBrand = Symbol("development-jupiter");
type Context = NonNullable<ReturnType<typeof developmentJupiterContext>>;
type Grant = ReturnType<typeof verifyDevelopmentJupiterApproval>;
type Access = {
  readonly [accessBrand]: true;
  readonly apiKey: string;
  readonly use: DevelopmentJupiterUse;
  readonly coordinator: ReturnType<typeof developmentJupiterCoordinator>;
  allowsDispatch(): boolean;
  allowsReferenceCosts(): boolean;
};

type Binding = {
  readonly context: Context;
  readonly apiKey: string;
  readonly url: string;
  readonly sql: postgres.Sql;
  readonly coordinator: Access["coordinator"];
  checking?: Promise<void>;
  roleValidUntil: number;
  checkUntil: number;
  grant: Grant;
};
let binding: Binding | undefined;

async function refresh(active: Binding) {
  const checkedAt = Date.now();
  active.grant = null;
  try {
    if (active.roleValidUntil <= checkedAt) {
      if (!await verifyDevelopmentMarketRole(active.sql)) return;
      active.roleValidUntil = checkedAt + 30_000;
    }
    const envelope = await active.sql.begin("read only", async tx => {
      await tx`SET LOCAL statement_timeout = '1500ms'`;
      const [row] = await tx<{ state: unknown }[]>`
        SELECT state FROM debro_transactions.jupiter_main_quota WHERE scope = 'development:approval'
          AND octet_length(state::text) <= 1600
      `;
      return row?.state;
    });
    const keyFingerprint = createHash("sha256").update(active.apiKey).digest("hex");
    active.grant = verifyDevelopmentJupiterApproval(active.context, envelope, keyFingerprint);
  } catch {
    active.grant = null;
  } finally {
    active.checkUntil = checkedAt + 5_000;
  }
}

/** The Development market login and coordinator are shared by all approved GET consumers. */
export async function getDevelopmentJupiterAccess(use: DevelopmentJupiterUse): Promise<Access | null> {
  const context = developmentJupiterContext(process.env, use);
  const { JUPITER_API_KEY: apiKey, DATABASE_URL: url } = process.env;
  if (!context || !url || !apiKey || /\s/u.test(apiKey)) return null;
  let options;
  try {
    options = pinnedDevelopmentDatabase(url, context.pooledHost);
  } catch {
    return null;
  }
  if (!options) return null;

  if (!binding) {
    const sql = postgres(options);
    binding = { apiKey, url, context, sql, coordinator: developmentJupiterCoordinator(sql),
      roleValidUntil: 0, checkUntil: 0, grant: null };
  }
  const active = binding;
  const matchesBinding = () => {
    const current = developmentJupiterContext(process.env, use);
    return current?.projectId === active.context.projectId && current.deploymentId === active.context.deploymentId &&
      current.revision === active.context.revision && current.publicKey === active.context.publicKey &&
      current.pooledHost === active.context.pooledHost &&
      process.env.JUPITER_API_KEY === active.apiKey && process.env.DATABASE_URL === active.url;
  };
  if (!matchesBinding()) return null;

  if (active.checkUntil <= Date.now()) {
    active.checking ??= refresh(active).finally(() => { active.checking = undefined; });
    await active.checking;
  }
  const allowsDispatch = () => {
    const grant = active.grant;
    const now = Date.now();
    return Boolean(grant?.[use] && now < Math.min(grant.expiresAt, active.checkUntil, active.roleValidUntil) && matchesBinding());
  };
  if (!allowsDispatch()) return null;
  return Object.freeze<Access>({ [accessBrand]: true, apiKey, use, coordinator: active.coordinator,
    allowsDispatch, allowsReferenceCosts: () => use === "market" && allowsDispatch() && active.grant?.referenceCosts === true });
}

export type DevelopmentJupiterAccess = NonNullable<Awaited<ReturnType<typeof getDevelopmentJupiterAccess>>>;
