-- Development-only forward migration, appended to the historical table definitions.
-- Keep the historical SQL names so the financial journal can reuse the existing services.
ALTER TABLE debro_transactions.canary_environment
  DROP CONSTRAINT canary_environment_id_check,
  ADD CONSTRAINT development_environment_id CHECK (id = 'development');

ALTER TABLE debro_transactions.canary_reviews
  ADD CONSTRAINT development_review_identity CHECK (
    format = 'current-v2'
    AND (payload->>'environment') IS NOT DISTINCT FROM environment
    AND (payload->>'network') IS NOT DISTINCT FROM 'mainnet');

ALTER TABLE debro_transactions.intents
  ADD CONSTRAINT development_intent_requires_review CHECK (canary_policy IS NOT NULL);

ALTER TABLE debro_transactions.jupiter_managed_orders
  DROP CONSTRAINT jupiter_managed_orders_environment_check,
  ADD CONSTRAINT development_managed_order_environment CHECK (environment = 'development'),
  ADD CONSTRAINT development_managed_order_enrollment FOREIGN KEY (environment)
    REFERENCES debro_transactions.canary_environment(id);

CREATE ROLE debro_development_transactions NOLOGIN NOINHERIT;

GRANT CONNECT ON DATABASE neondb TO debro_development_transactions;
GRANT USAGE ON SCHEMA debro_transactions TO debro_development_transactions;
GRANT SELECT ON debro_transactions.canary_environment, debro_transactions.canary_legacy_provenance
  TO debro_development_transactions;
GRANT SELECT, INSERT ON debro_transactions.intents, debro_transactions.canary_reviews,
  debro_transactions.canary_recovery, debro_transactions.canary_approval_seals,
  debro_transactions.canary_finalized_receipts, debro_transactions.jupiter_managed_orders
  TO debro_development_transactions;
GRANT UPDATE (status, reservation, updated_at_ms, reconciliation, submission_at_ms, attempt_id,
  signer_slots, signature, provider_outcome, settled_day)
  ON debro_transactions.intents TO debro_development_transactions;
GRANT UPDATE (revision, progress) ON debro_transactions.canary_recovery TO debro_development_transactions;
GRANT UPDATE (status, order_error, updated_at_ms, output_atoms, minimum_output_atoms, provider_request_id,
  transaction, last_valid_block_height, provider_expires_at_ms, economics, display, commitment,
  approved_at_ms, message_commitment, submission_id, submission_at_ms, signature, execute_result)
  ON debro_transactions.jupiter_managed_orders TO debro_development_transactions;

-- Fail the entire bootstrap on effective inherited or default privileges that
-- would cross roles or allow administrative or destructive journal operations.
DO $$
DECLARE market name := 'debro_development_market';
DECLARE runtime name := 'debro_development_transactions';
BEGIN
  IF has_database_privilege(runtime, current_database(), 'CREATE,TEMP')
    OR EXISTS (SELECT 1 FROM pg_namespace WHERE has_schema_privilege(runtime, oid, 'CREATE'))
    OR EXISTS (
      SELECT 1 FROM pg_class c WHERE c.relnamespace = 'debro_transactions'::regnamespace AND c.relkind = 'r'
        AND (
          has_table_privilege(runtime, c.oid, 'DELETE,TRUNCATE,TRIGGER')
          OR has_any_column_privilege(runtime, c.oid, 'REFERENCES')
          OR (c.oid = 'debro_transactions.jupiter_main_quota'::regclass
            AND has_any_column_privilege(runtime, c.oid, 'SELECT,INSERT,UPDATE'))
          OR (c.oid <> 'debro_transactions.jupiter_main_quota'::regclass
            AND has_any_column_privilege(market, c.oid, 'SELECT,INSERT,UPDATE,REFERENCES'))
          OR (c.relname IN ('canary_environment', 'canary_legacy_provenance', 'canary_lifecycle_evidence')
            AND has_any_column_privilege(runtime, c.oid, 'INSERT,UPDATE'))
          OR (c.relname IN ('canary_reviews', 'canary_approval_seals', 'canary_finalized_receipts')
            AND has_any_column_privilege(runtime, c.oid, 'UPDATE'))
        )
    )
  THEN RAISE EXCEPTION 'unexpected Development transaction grants';
  END IF;
END $$;
