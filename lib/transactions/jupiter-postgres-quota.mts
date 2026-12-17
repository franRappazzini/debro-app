import type postgres from "postgres";
import { createJupiterCoordinator, initialJupiterQuota, type JupiterQuotaState, type JupiterQuotaStore } from "./jupiter-request-coordinator.mts";

export function postgresJupiterQuota(sql: postgres.Sql, scope: string): JupiterQuotaStore {
  return change => sql.begin(async transaction => {
    await transaction`SELECT set_config('lock_timeout', '500ms', true), set_config('statement_timeout', '1500ms', true)`;
    // The volatile timestamp is sampled after the locked row is available.
    const locked = () => transaction<{ state: JupiterQuotaState; now: number }[]>`WITH locked AS MATERIALIZED (
        SELECT state FROM debro_transactions.jupiter_main_quota WHERE scope = ${scope} FOR UPDATE
      )
      SELECT state, floor(extract(epoch from clock_timestamp()) * 1000)::float8 AS now FROM locked`;
    let [row] = await locked();
    if (!row) {
      await transaction`INSERT INTO debro_transactions.jupiter_main_quota (scope, state)
        VALUES (${scope}, ${transaction.json(initialJupiterQuota())}) ON CONFLICT DO NOTHING`;
      [row] = await locked();
    }
    const result = change(row.state, row.now);
    await transaction`UPDATE debro_transactions.jupiter_main_quota SET state = ${transaction.json(row.state)} WHERE scope = ${scope}`;
    return { result };
  }).then(({ result }) => result);
}

/** Development-local pacing. Live composition requires a separately approved allocation. */
export function developmentJupiterCoordinator(sql: postgres.Sql) {
  return createJupiterCoordinator(postgresJupiterQuota(sql, "development:main"), 30, 2_000);
}

/** Check the pooled login without reading quota state or any transaction records. */
export function verifyDevelopmentMarketRole(sql: postgres.Sql) {
  return sql.begin("read only", async tx => {
    await tx`SET LOCAL statement_timeout = '1500ms'`;
    await tx`SET LOCAL search_path = pg_catalog`;
    const [row] = await tx<{ verified: boolean }[]>`
      SELECT current_database() = 'neondb' AND session_user = 'debro_development_market'
        AND current_user = session_user AND NOT (r.rolsuper OR r.rolinherit OR r.rolcreaterole OR
          r.rolcreatedb OR r.rolreplication OR r.rolbypassrls)
        AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member = r.oid)
        AND NOT has_database_privilege(current_database(), 'CREATE,TEMP,CONNECT WITH GRANT OPTION')
        AND has_schema_privilege(c.relnamespace, 'USAGE')
        AND NOT has_schema_privilege(c.relnamespace, 'USAGE WITH GRANT OPTION')
        AND NOT EXISTS (SELECT FROM pg_namespace WHERE has_schema_privilege(oid, 'CREATE'))
        AND NOT EXISTS (SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND p.prosecdef
            AND has_function_privilege(p.oid, 'EXECUTE') AND has_schema_privilege(n.oid, 'USAGE'))
        AND to_regnamespace('debro_edgar') IS NULL
        AND c.relowner <> r.oid AND c.relkind = 'r' AND c.relpersistence = 'p' AND NOT c.relispartition
        AND NOT c.relrowsecurity AND NOT c.relhasrules
        AND NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid = c.oid)
        AND NOT EXISTS (SELECT FROM pg_inherits WHERE inhrelid = c.oid OR inhparent = c.oid)
        AND (SELECT count(*) = 1 AND bool_and(indisprimary AND indisvalid AND indisready AND indimmediate
              AND indnatts = 1 AND pg_get_indexdef(indexrelid, 1, false) = 'scope')
             FROM pg_index WHERE indrelid = c.oid)
        AND (SELECT array_agg(attname::text || ':' || atttypid::regtype::text ||
              CASE WHEN attnotnull AND NOT atthasdef AND attgenerated = '' AND attidentity = '' THEN '' ELSE '?' END
              ORDER BY attname)
             FROM pg_attribute WHERE attrelid = c.oid AND attnum > 0 AND NOT attisdropped) = ARRAY['scope:text', 'state:jsonb']
        AND NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid = c.oid
          AND (NOT convalidated OR condeferrable OR contype NOT IN ('p', 'n')))
        AND NOT EXISTS (SELECT FROM aclexplode(c.relacl) acl WHERE acl.grantee IN (0, r.oid))
        AND (SELECT count(*) = 5 AND bool_and(acl.grantee = r.oid AND NOT acl.is_grantable AND
                (a.attname, acl.privilege_type) IN (('scope','SELECT'), ('scope','INSERT'),
                  ('state','SELECT'), ('state','INSERT'), ('state','UPDATE')))
             FROM pg_attribute a CROSS JOIN LATERAL aclexplode(a.attacl) acl
             WHERE a.attrelid = c.oid AND acl.grantee IN (0, r.oid))
        AND NOT EXISTS (
          SELECT FROM pg_class other JOIN pg_namespace n ON n.oid = other.relnamespace
          WHERE other.oid <> c.oid AND n.nspname NOT IN ('pg_catalog', 'information_schema')
            AND n.nspname !~ '^pg_(toast|temp)' AND (
              (other.relkind IN ('r','p','v','m','f') AND (
                has_any_column_privilege(other.oid, 'SELECT,INSERT,UPDATE,REFERENCES')
                OR has_table_privilege(other.oid, 'DELETE,TRUNCATE,TRIGGER')
                OR EXISTS (SELECT FROM aclexplode(other.relacl) acl WHERE acl.grantee IN (0,r.oid))))
              OR (other.relkind = 'S' AND has_sequence_privilege(other.oid, 'USAGE,SELECT,UPDATE'))
            )
        ) AS verified
      FROM pg_roles r JOIN pg_class c ON c.oid = to_regclass('debro_transactions.jupiter_main_quota')
      WHERE r.rolname = current_user
    `;
    return row?.verified === true;
  }).catch(() => false);
}
