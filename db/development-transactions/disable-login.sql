BEGIN;

-- Run only on the same pinned Development endpoint, after stopping new
-- financial admission. Leave grants available to an existing authorized
-- recovery process until submitted and ambiguous attempts are reconciled.
DO $$
BEGIN
  IF current_database() <> 'neondb' OR NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = to_regclass('debro_transactions.canary_environment')
      AND conname = 'development_environment_id' AND convalidated
  ) THEN RAISE EXCEPTION 'unexpected Development transaction database';
  END IF;
END $$;

ALTER ROLE debro_development_transactions NOLOGIN;

COMMIT;
