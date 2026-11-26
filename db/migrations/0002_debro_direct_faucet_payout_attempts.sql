-- Additive payout journal. Apply after 0001, with Human Owner approval for any live database.
CREATE TABLE IF NOT EXISTS debro_direct.faucet_payout_attempts (
  idempotency_key text PRIMARY KEY REFERENCES debro_direct.faucet_claims (idempotency_key),
  signature text NOT NULL UNIQUE CHECK (signature <> ''),
  message_hash text NOT NULL CHECK (message_hash ~ '^[0-9a-f]{64}$'),
  blockhash text NOT NULL CHECK (blockhash <> ''),
  last_valid_block_height text NOT NULL CHECK (last_valid_block_height ~ '^(0|[1-9][0-9]*)$'),
  state text NOT NULL DEFAULT 'prepared',
  prepared_at timestamptz NOT NULL,
  submitted_at timestamptz,
  finished_at timestamptz,
  CONSTRAINT faucet_payout_attempts_lifecycle_check CHECK (
    (state = 'prepared' AND submitted_at IS NULL AND finished_at IS NULL)
    OR (state = 'submitted' AND submitted_at IS NOT NULL AND finished_at IS NULL)
    OR (state IN ('confirmed', 'failed') AND finished_at IS NOT NULL)
  )
);
