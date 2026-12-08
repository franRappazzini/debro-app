BEGIN;
-- Independent corporate research data. No user, wallet, transaction or trade records.
CREATE SCHEMA IF NOT EXISTS debro_edgar;
CREATE TABLE debro_edgar.security_mapping (
  asset_id text PRIMARY KEY CHECK (asset_id ~ '^[a-z0-9][a-z0-9._-]{0,63}$'),
  security jsonb NOT NULL CHECK (jsonb_typeof(security)='object'),
  status text NOT NULL CHECK (status IN ('verified','candidate','ambiguous','unmapped','unsupported','unavailable')),
  cik text CHECK (cik IS NULL OR cik ~ '^[0-9]{10}$'),
  eligible boolean NOT NULL DEFAULT false,
  evidence jsonb NOT NULL CHECK (jsonb_typeof(evidence)='object'),
  checked_at timestamptz NOT NULL,
  CHECK (NOT eligible OR (status='verified' AND cik IS NOT NULL))
);
CREATE TABLE debro_edgar.issuer_snapshots (
  cik text NOT NULL CHECK (cik ~ '^[0-9]{10}$'),
  methodology_version text NOT NULL,
  issuer jsonb NOT NULL CHECK (jsonb_typeof(issuer)='object'),
  fundamentals jsonb CHECK (fundamentals IS NULL OR jsonb_typeof(fundamentals)='object'),
  fundamentals_checked_at timestamptz, fundamentals_built_at timestamptz,
  fundamentals_attempted_at timestamptz, fundamentals_error text,
  filings jsonb CHECK (filings IS NULL OR jsonb_typeof(filings)='array'),
  filings_checked_at timestamptz, filings_built_at timestamptz,
  filings_attempted_at timestamptz, filings_error text,
  PRIMARY KEY (cik, methodology_version)
);
CREATE TABLE debro_edgar.ingestion_progress (
  cik text PRIMARY KEY CHECK (cik ~ '^[0-9]{10}$'),
  state text NOT NULL CHECK (state IN ('pending','complete','partial','failed')),
  attempted_at timestamptz, retry_after timestamptz, reason text
);
CREATE TABLE debro_edgar.provider_control (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  next_allowed_at timestamptz NOT NULL DEFAULT '-infinity',
  cooldown_until timestamptz NOT NULL DEFAULT '-infinity'
);
INSERT INTO debro_edgar.provider_control (id) VALUES (true);
COMMIT;
