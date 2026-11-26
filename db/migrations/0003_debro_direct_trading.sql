-- Apply on the isolated Devnet trading database after Owner approval.
CREATE SCHEMA IF NOT EXISTS debro_direct;

CREATE TABLE IF NOT EXISTS debro_direct.trades (
  id uuid PRIMARY KEY,
  user_id text NOT NULL,
  wallet text NOT NULL,
  status text NOT NULL CHECK (status IN ('prepared', 'signing', 'pending', 'finalized', 'failed')),
  preparation jsonb NOT NULL,
  signature text UNIQUE,
  closes_order boolean,
  refund_atoms text,
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  expires_at timestamptz NOT NULL DEFAULT statement_timestamp() + interval '2 minutes',
  CHECK (status NOT IN ('pending', 'finalized') OR signature IS NOT NULL),
  CHECK (status NOT IN ('prepared', 'signing') OR signature IS NULL)
);

CREATE UNIQUE INDEX IF NOT EXISTS direct_trade_active_wallet
  ON debro_direct.trades (wallet) WHERE status IN ('prepared', 'signing', 'pending');
CREATE INDEX IF NOT EXISTS direct_trade_user_day ON debro_direct.trades (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS direct_trade_wallet_day ON debro_direct.trades (wallet, created_at DESC);
