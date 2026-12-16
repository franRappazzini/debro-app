-- Run only through the generated Development bootstrap. A database and role
-- name can be reused across Neon branches. Verify the endpoint before connecting.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
SELECT pg_advisory_xact_lock(38142097, 328);

DO $$
DECLARE market name := 'debro_development_market';
BEGIN
  IF current_database() <> 'neondb'
    OR to_regclass('debro_transactions.jupiter_main_quota') IS NULL
    OR to_regnamespace('debro_edgar') IS NOT NULL
    OR EXISTS (SELECT 1 FROM pg_roles WHERE rolname IN ('debro_development_transactions', 'debro_canary_runtime'))
    OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = market
      AND NOT (rolsuper OR rolinherit OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls)
      AND NOT EXISTS (SELECT 1 FROM pg_auth_members WHERE member = pg_roles.oid))
    OR EXISTS (
      SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
        AND n.nspname !~ '^pg_(toast|temp)'
        AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
        AND c.oid <> to_regclass('debro_transactions.jupiter_main_quota')
    )
  THEN RAISE EXCEPTION 'unexpected Development quota-only baseline';
  END IF;

  IF (
    SELECT array_agg(attname::text || ':' || atttypid::regtype::text ||
      CASE WHEN attnotnull THEN '' ELSE '?' END ORDER BY attname)
    FROM pg_attribute
    WHERE attrelid = 'debro_transactions.jupiter_main_quota'::regclass
      AND attnum > 0 AND NOT attisdropped
  ) IS DISTINCT FROM ARRAY['scope:text', 'state:jsonb'] OR NOT EXISTS (
    SELECT 1 FROM pg_index
    WHERE indrelid = 'debro_transactions.jupiter_main_quota'::regclass AND indisprimary AND indisvalid
      AND indnatts = 1 AND pg_get_indexdef(indexrelid, 1, false) = 'scope'
  ) THEN RAISE EXCEPTION 'unexpected Development quota table';
  END IF;

  IF NOT has_schema_privilege(market, 'debro_transactions', 'USAGE')
    OR has_database_privilege(market, current_database(), 'CREATE,TEMP')
    OR EXISTS (SELECT 1 FROM pg_namespace WHERE has_schema_privilege(market, oid, 'CREATE'))
    OR NOT has_column_privilege(market, 'debro_transactions.jupiter_main_quota', 'scope', 'SELECT')
    OR NOT has_column_privilege(market, 'debro_transactions.jupiter_main_quota', 'scope', 'INSERT')
    OR NOT has_column_privilege(market, 'debro_transactions.jupiter_main_quota', 'state', 'SELECT')
    OR NOT has_column_privilege(market, 'debro_transactions.jupiter_main_quota', 'state', 'INSERT')
    OR NOT has_column_privilege(market, 'debro_transactions.jupiter_main_quota', 'state', 'UPDATE')
    OR has_column_privilege(market, 'debro_transactions.jupiter_main_quota', 'scope', 'UPDATE')
    OR has_any_column_privilege(market, 'debro_transactions.jupiter_main_quota', 'REFERENCES')
    OR has_table_privilege(market, 'debro_transactions.jupiter_main_quota', 'DELETE,TRUNCATE,TRIGGER')
  THEN RAISE EXCEPTION 'unexpected Development market privileges';
  END IF;
END $$;
