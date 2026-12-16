BEGIN;
CREATE SCHEMA debro_transactions;
CREATE TABLE debro_transactions.intents (
  id uuid PRIMARY KEY,
  user_id text NOT NULL CHECK (length(user_id) > 0),
  wallet text NOT NULL CHECK (length(wallet) BETWEEN 32 AND 44),
  network text NOT NULL CHECK (network = 'mainnet'),
  idempotency_key text NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 128),
  provider_request_id text NOT NULL CHECK (length(provider_request_id) BETWEEN 1 AND 128),
  payload_hash text NOT NULL CHECK (payload_hash ~ '^[a-f0-9]{64}$'),
  message_commitment text NOT NULL CHECK (message_commitment ~ '^[a-f0-9]{64}$'),
  account_commitment text NOT NULL CHECK (account_commitment ~ '^[a-f0-9]{64}$'),
  effect_commitment text NOT NULL CHECK (effect_commitment ~ '^[a-f0-9]{64}$'),
  bounds jsonb NOT NULL CHECK (jsonb_typeof(bounds) = 'object'),
  status text NOT NULL CHECK (status IN ('prepared', 'signing', 'pending', 'finalized', 'failed', 'expired')),
  created_at_ms bigint NOT NULL,
  updated_at_ms bigint NOT NULL,
  expires_at_ms bigint NOT NULL,
  exposure_microdollars bigint NOT NULL CHECK (exposure_microdollars BETWEEN 1 AND 1000000000),
  reserved_day date NOT NULL,
  reservation text NOT NULL CHECK (reservation IN ('held', 'settled', 'released')),
  settled_day date,
  attempt_id uuid UNIQUE,
  signature text UNIQUE CHECK (length(signature) BETWEEN 64 AND 88),
  submission_at_ms bigint,
  provider_outcome jsonb,
  reconciliation jsonb,
  UNIQUE (user_id, idempotency_key),
  UNIQUE (network, provider_request_id),
  UNIQUE (network, message_commitment),
  CHECK (expires_at_ms > created_at_ms AND updated_at_ms >= created_at_ms),
  CHECK ((attempt_id IS NULL) = (signature IS NULL) AND (attempt_id IS NULL) = (submission_at_ms IS NULL)),
  CHECK (status NOT IN ('pending', 'finalized', 'failed') OR attempt_id IS NOT NULL),
  CHECK (status NOT IN ('prepared', 'signing') OR attempt_id IS NULL),
  CHECK ((reservation = 'settled') = (settled_day IS NOT NULL)),
  CHECK ((status IN ('prepared', 'signing', 'pending')) = (reservation = 'held')),
  CHECK ((status IN ('finalized', 'failed')) = (reservation = 'settled')),
  CHECK ((status = 'expired') = (reservation = 'released')),
  CHECK (status NOT IN ('finalized', 'failed', 'expired') OR reconciliation IS NOT NULL)
);
CREATE INDEX transaction_reservations_by_owner
  ON debro_transactions.intents (user_id, reserved_day, settled_day)
  WHERE reservation <> 'released';
COMMIT;
