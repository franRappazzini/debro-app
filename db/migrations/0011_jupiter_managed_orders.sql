BEGIN;

CREATE TABLE debro_transactions.jupiter_managed_orders (
  id uuid PRIMARY KEY,
  environment text NOT NULL CHECK (environment = 'gecko-mainnet'),
  user_id text NOT NULL CHECK (length(user_id) > 0),
  session_id text NOT NULL CHECK (length(session_id) > 0),
  wallet text NOT NULL CHECK (length(wallet) BETWEEN 32 AND 44),
  idempotency_key text NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 128),
  asset_id text NOT NULL CHECK (length(asset_id) BETWEEN 1 AND 64),
  asset_mint text NOT NULL CHECK (length(asset_mint) BETWEEN 32 AND 44),
  asset_decimals smallint NOT NULL CHECK (asset_decimals BETWEEN 0 AND 255),
  quantity_scale jsonb NOT NULL CHECK (jsonb_typeof(quantity_scale) = 'object'),
  direction text NOT NULL CHECK (direction IN ('buy', 'sell')),
  input_mint text NOT NULL CHECK (length(input_mint) BETWEEN 32 AND 44),
  output_mint text NOT NULL CHECK (length(output_mint) BETWEEN 32 AND 44),
  input_atoms text NOT NULL CHECK (input_atoms ~ '^[1-9][0-9]{0,19}$'),
  requested_slippage_bps integer CHECK (requested_slippage_bps IS NULL OR requested_slippage_bps BETWEEN 0 AND 10000),
  output_atoms text CHECK (output_atoms IS NULL OR output_atoms ~ '^[1-9][0-9]{0,19}$'),
  minimum_output_atoms text CHECK (minimum_output_atoms IS NULL OR minimum_output_atoms ~ '^[0-9]{1,20}$'),
  provider_request_id text UNIQUE CHECK (provider_request_id IS NULL OR length(provider_request_id) BETWEEN 1 AND 128),
  transaction text,
  last_valid_block_height text CHECK (last_valid_block_height IS NULL OR last_valid_block_height ~ '^(0|[1-9][0-9]{0,19})$'),
  provider_expires_at_ms bigint,
  economics jsonb CHECK (economics IS NULL OR jsonb_typeof(economics) = 'object'),
  display jsonb CHECK (display IS NULL OR jsonb_typeof(display) = 'object'),
  commitment text CHECK (commitment IS NULL OR commitment ~ '^[a-f0-9]{64}$'),
  message_commitment text CHECK (message_commitment IS NULL OR message_commitment ~ '^[a-f0-9]{64}$'),
  status text NOT NULL CHECK (status IN ('ordering', 'unavailable', 'reviewed', 'approved', 'pending', 'succeeded', 'failed', 'unresolved')),
  order_error text CHECK (order_error IS NULL OR length(order_error) BETWEEN 1 AND 400),
  approved_at_ms bigint,
  submission_id uuid UNIQUE,
  submission_at_ms bigint,
  signature text UNIQUE CHECK (signature IS NULL OR length(signature) BETWEEN 64 AND 88),
  execute_result jsonb CHECK (execute_result IS NULL OR jsonb_typeof(execute_result) = 'object'),
  created_at_ms bigint NOT NULL,
  updated_at_ms bigint NOT NULL CHECK (updated_at_ms >= created_at_ms),
  UNIQUE (environment, user_id, session_id, wallet, idempotency_key),
  CHECK (input_mint <> output_mint),
  CHECK (status IN ('ordering', 'unavailable') OR (provider_request_id IS NOT NULL AND transaction IS NOT NULL
    AND output_atoms IS NOT NULL AND minimum_output_atoms IS NOT NULL AND commitment IS NOT NULL)),
  CHECK ((status IN ('pending', 'succeeded', 'failed', 'unresolved')) = (submission_id IS NOT NULL)),
  CHECK ((submission_id IS NULL) = (submission_at_ms IS NULL)),
  CHECK (status <> 'succeeded' OR signature IS NOT NULL)
);

CREATE INDEX jupiter_managed_orders_owner_recent
  ON debro_transactions.jupiter_managed_orders (environment, user_id, wallet, created_at_ms DESC);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'debro_canary_runtime') THEN
    GRANT SELECT, INSERT, UPDATE ON debro_transactions.jupiter_managed_orders TO debro_canary_runtime;
  END IF;
END $$;

COMMIT;
