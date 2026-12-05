BEGIN;

-- D4-R.3: trusted consent provenance. The mutable review payload is never the
-- authority by itself. A current review is authorized only through an
-- append-only approval seal written atomically with its reservation, while a
-- genuine pre-D4-R.3 operation is recoverable only through an Owner-written
-- legacy provenance record populated at an explicit forward-only cutover.
ALTER TABLE debro_transactions.canary_reviews
  ADD COLUMN format text NOT NULL DEFAULT 'current-v2'
    CHECK (format IN ('current-v2', 'legacy'));

CREATE TABLE debro_transactions.canary_approval_seals (
  environment text NOT NULL REFERENCES debro_transactions.canary_environment(id),
  review_id uuid NOT NULL REFERENCES debro_transactions.canary_reviews(id),
  intent_id uuid NOT NULL,
  commitment text NOT NULL CHECK (commitment ~ '^[a-f0-9]{64}$'),
  projection jsonb NOT NULL CHECK (jsonb_typeof(projection) = 'object'),
  projection_commitment text NOT NULL CHECK (projection_commitment ~ '^[a-f0-9]{64}$'),
  authorization_revision text,
  managed_sale_authorization text,
  policy_commitment text,
  message_commitment text NOT NULL CHECK (message_commitment ~ '^[a-f0-9]{64}$'),
  effect_commitment text NOT NULL CHECK (effect_commitment ~ '^[a-f0-9]{64}$'),
  sealed_at_ms bigint NOT NULL,
  PRIMARY KEY (environment, review_id),
  UNIQUE (environment, intent_id)
);

-- Owner-written at cutover, runtime read-only. `original_*` commitments are the
-- authenticated values from the frozen pre-D4-R.3 source, never recomputed from
-- a mutable modern record.
CREATE TABLE debro_transactions.canary_legacy_provenance (
  environment text NOT NULL REFERENCES debro_transactions.canary_environment(id),
  operation_id uuid PRIMARY KEY,
  writer_revision text NOT NULL CHECK (length(writer_revision) BETWEEN 1 AND 128),
  source_digest text NOT NULL CHECK (source_digest ~ '^[a-f0-9]{64}$'),
  original_review_commitment text NOT NULL CHECK (original_review_commitment ~ '^[a-f0-9]{64}$'),
  original_approval_commitment text NOT NULL CHECK (original_approval_commitment ~ '^[a-f0-9]{64}$'),
  original_intent_hash text NOT NULL CHECK (original_intent_hash ~ '^[a-f0-9]{64}$'),
  original_checkpoint jsonb,
  imported_at_ms bigint NOT NULL,
  imported_by text NOT NULL CHECK (length(imported_by) BETWEEN 1 AND 128)
);

-- Append-only terminal evidence. Once a ledger operation settles, its debit,
-- credit, slot, costs and state cannot be rewritten.
CREATE TABLE debro_transactions.canary_finalized_receipts (
  environment text NOT NULL REFERENCES debro_transactions.canary_environment(id),
  operation_id uuid PRIMARY KEY,
  attempt_id uuid NOT NULL,
  signature text NOT NULL,
  slot text NOT NULL,
  state text NOT NULL CHECK (state IN ('finalized-success', 'finalized-failure')),
  input_debit text,
  output_credit text,
  user_network_lamports text,
  user_setup_lamports text,
  reconciliation jsonb NOT NULL CHECK (jsonb_typeof(reconciliation) = 'object'),
  recorded_at_ms bigint NOT NULL
);

CREATE FUNCTION debro_transactions.reject_append_only_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'append-only canary provenance cannot be modified';
END $$;

CREATE TRIGGER canary_approval_seals_append_only
  BEFORE UPDATE OR DELETE ON debro_transactions.canary_approval_seals
  FOR EACH ROW EXECUTE FUNCTION debro_transactions.reject_append_only_mutation();
CREATE TRIGGER canary_legacy_provenance_append_only
  BEFORE UPDATE OR DELETE ON debro_transactions.canary_legacy_provenance
  FOR EACH ROW EXECUTE FUNCTION debro_transactions.reject_append_only_mutation();
CREATE TRIGGER canary_finalized_receipts_append_only
  BEFORE UPDATE OR DELETE ON debro_transactions.canary_finalized_receipts
  FOR EACH ROW EXECUTE FUNCTION debro_transactions.reject_append_only_mutation();

-- Row triggers do not fire for TRUNCATE. Deny it explicitly so a role with an
-- inherited or accidental TRUNCATE grant still cannot erase provenance.
CREATE FUNCTION debro_transactions.reject_provenance_truncate() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  -- The table owner (or a superuser) is the trusted cutover authority and can
  -- still prepare a disposable database. The runtime, which never owns the
  -- tables, is denied even if it inherits a TRUNCATE grant.
  IF current_setting('is_superuser') = 'on'
      OR pg_has_role(current_user, (SELECT relowner FROM pg_class WHERE oid = TG_RELID), 'MEMBER') THEN
    RETURN NULL;
  END IF;
  RAISE EXCEPTION 'append-only canary provenance cannot be truncated';
END $$;

CREATE TRIGGER canary_approval_seals_no_truncate
  BEFORE TRUNCATE ON debro_transactions.canary_approval_seals
  FOR EACH STATEMENT EXECUTE FUNCTION debro_transactions.reject_provenance_truncate();
CREATE TRIGGER canary_legacy_provenance_no_truncate
  BEFORE TRUNCATE ON debro_transactions.canary_legacy_provenance
  FOR EACH STATEMENT EXECUTE FUNCTION debro_transactions.reject_provenance_truncate();
CREATE TRIGGER canary_finalized_receipts_no_truncate
  BEFORE TRUNCATE ON debro_transactions.canary_finalized_receipts
  FOR EACH STATEMENT EXECUTE FUNCTION debro_transactions.reject_provenance_truncate();

-- The review classification is trusted, so it must not drift after insert. The
-- only permitted transition is the Owner's forward-only cutover from
-- current-v2 to legacy; a legacy row is frozen and cannot become current again.
CREATE FUNCTION debro_transactions.canary_review_format_forward_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.format = 'legacy' AND NEW.format <> 'legacy' THEN
    RAISE EXCEPTION 'canary review format cannot move back from legacy';
  END IF;
  IF OLD.format = 'legacy' AND NEW IS DISTINCT FROM OLD THEN
    RAISE EXCEPTION 'legacy canary review is immutable';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER canary_reviews_format_forward_only
  BEFORE UPDATE ON debro_transactions.canary_reviews
  FOR EACH ROW EXECUTE FUNCTION debro_transactions.canary_review_format_forward_only();

-- A current canary intent exists only with its exact seal; a legacy intent is
-- usable only after authenticated provenance exists. The constraint trigger is
-- deferred so the seal, intent and receipt can be written in one transaction.
CREATE FUNCTION debro_transactions.canary_require_consent_provenance() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE format text; proven boolean;
BEGIN
  IF NEW.canary_policy IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT r.format INTO format FROM debro_transactions.canary_reviews r WHERE r.id = NEW.canary_review_id;
  IF format = 'legacy' THEN
    SELECT EXISTS (SELECT 1 FROM debro_transactions.canary_legacy_provenance p WHERE p.operation_id = NEW.id)
      INTO proven;
    IF NOT proven THEN
      RAISE EXCEPTION 'canary-legacy-provenance-required';
    END IF;
  ELSE
    SELECT EXISTS (SELECT 1 FROM debro_transactions.canary_approval_seals s
      WHERE s.review_id = NEW.canary_review_id AND s.intent_id = NEW.id AND s.commitment = NEW.payload_hash)
      INTO proven;
    IF NOT proven THEN
      RAISE EXCEPTION 'canary-approval-seal-required';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE CONSTRAINT TRIGGER canary_intent_consent_provenance
  AFTER INSERT OR UPDATE ON debro_transactions.intents
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION debro_transactions.canary_require_consent_provenance();

-- Terminal journal state must have its matching append-only receipt, and the
-- receipt's accounting facts must equal the journal's own terminal record.
CREATE FUNCTION debro_transactions.canary_require_finalized_receipt() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.canary_policy IS NULL OR NEW.status NOT IN ('finalized', 'failed') THEN
    RETURN NEW;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM debro_transactions.canary_finalized_receipts f
    WHERE f.operation_id = NEW.id AND f.attempt_id = NEW.attempt_id
      AND f.signature = NEW.signature
      AND f.slot IS NOT DISTINCT FROM NEW.reconciliation->>'slot'
      AND f.input_debit IS NOT DISTINCT FROM NEW.reconciliation->>'inputDebitAtoms'
      AND f.output_credit IS NOT DISTINCT FROM NEW.reconciliation->>'outputCreditAtoms'
      AND f.user_network_lamports IS NOT DISTINCT FROM NEW.reconciliation->>'userNetworkLamports'
      AND f.user_setup_lamports IS NOT DISTINCT FROM NEW.reconciliation->>'userSetupLamports'
      AND f.state = CASE WHEN NEW.status = 'finalized' THEN 'finalized-success' ELSE 'finalized-failure' END) THEN
    RAISE EXCEPTION 'canary-finalized-receipt-required';
  END IF;
  RETURN NEW;
END $$;

CREATE CONSTRAINT TRIGGER canary_intent_finalized_receipt
  AFTER INSERT OR UPDATE ON debro_transactions.intents
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION debro_transactions.canary_require_finalized_receipt();

-- The migration owner keeps full control. The documented runtime role gets
-- append-only seal/receipt writes and read-only legacy provenance. Roles in
-- disposable databases may not exist, so grants are applied only when present.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'debro_canary_runtime') THEN
    GRANT SELECT, INSERT ON debro_transactions.canary_approval_seals TO debro_canary_runtime;
    GRANT SELECT, INSERT ON debro_transactions.canary_finalized_receipts TO debro_canary_runtime;
    GRANT SELECT ON debro_transactions.canary_legacy_provenance TO debro_canary_runtime;
    REVOKE UPDATE, DELETE, TRUNCATE ON debro_transactions.canary_approval_seals,
      debro_transactions.canary_finalized_receipts, debro_transactions.canary_legacy_provenance
      FROM debro_canary_runtime;
  END IF;
END $$;

COMMIT;
