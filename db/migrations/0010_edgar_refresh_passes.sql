BEGIN;
-- Additive only: durable refresh evidence and bounded scheduled pass checkpoints.
ALTER TABLE debro_edgar.ingestion_progress
  ADD COLUMN facts_evidence text,
  ADD COLUMN facts_attempts integer NOT NULL DEFAULT 0 CHECK (facts_attempts >= 0);
CREATE TABLE debro_edgar.refresh_passes (
  slot timestamptz PRIMARY KEY,
  mode text NOT NULL CHECK (mode IN ('full','incremental')),
  requested_mode text NOT NULL CHECK (requested_mode IN ('full','incremental')),
  started_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  completed_at timestamptz,
  status text NOT NULL CHECK (status IN ('running','complete','incomplete','deferred')),
  reason text,
  work jsonb NOT NULL CHECK (jsonb_typeof(work)='array'),
  remaining jsonb NOT NULL CHECK (jsonb_typeof(remaining)='array'),
  summary jsonb CHECK (summary IS NULL OR jsonb_typeof(summary)='object')
);
COMMIT;
