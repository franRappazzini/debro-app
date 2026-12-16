BEGIN;

-- Only the isolated database may be enrolled by its operator, after verification.
-- Applying the schema alone leaves all canary read-only storage unavailable.
CREATE TABLE debro_transactions.canary_environment (
  id text PRIMARY KEY CHECK (id = 'gecko-mainnet'),
  genesis text NOT NULL CHECK (genesis = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d'),
  privy_app_id text NOT NULL CHECK (length(privy_app_id) BETWEEN 1 AND 128)
);

CREATE TABLE debro_transactions.canary_reviews (
  id uuid PRIMARY KEY,
  environment text NOT NULL REFERENCES debro_transactions.canary_environment(id),
  user_id text NOT NULL,
  session_id text NOT NULL,
  wallet text NOT NULL,
  idempotency_key text NOT NULL,
  expires_at_ms bigint NOT NULL,
  commitment text NOT NULL CHECK (length(commitment) = 64),
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  UNIQUE (environment, user_id, session_id, wallet, idempotency_key)
);

CREATE TABLE debro_transactions.canary_recovery (
  environment text NOT NULL REFERENCES debro_transactions.canary_environment(id),
  id uuid NOT NULL,
  target_commitment text NOT NULL CHECK (length(target_commitment) = 64),
  revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0),
  progress jsonb NOT NULL CHECK (jsonb_typeof(progress) = 'object'),
  PRIMARY KEY (environment, id)
);

COMMIT;
