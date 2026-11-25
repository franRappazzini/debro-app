-- DeBro Direct demo-token faucet: durable claim ledger and reservation lock.
-- Additive and idempotent. This file is reviewed, never applied automatically.
-- Do NOT execute against a live Neon branch without Human Owner approval.

CREATE SCHEMA IF NOT EXISTS debro_direct;

CREATE TABLE IF NOT EXISTS debro_direct.faucet_claims (
  idempotency_key text PRIMARY KEY,
  privy_user_id text NOT NULL,
  wallet_address text NOT NULL,
  status text NOT NULL,
  transaction_signature text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  CONSTRAINT faucet_claims_status_check
    CHECK (status IN ('pending', 'confirmed', 'failed')),
  -- A claim may only be marked confirmed once a real signature is recorded.
  CONSTRAINT faucet_claims_confirmed_signature_check
    CHECK (status <> 'confirmed' OR transaction_signature IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS faucet_claims_wallet_created_idx
  ON debro_direct.faucet_claims (wallet_address, created_at);

CREATE INDEX IF NOT EXISTS faucet_claims_user_created_idx
  ON debro_direct.faucet_claims (privy_user_id, created_at);

CREATE INDEX IF NOT EXISTS faucet_claims_status_created_idx
  ON debro_direct.faucet_claims (status, created_at);

-- Single-row mutex. Reservation transactions lock this row with FOR UPDATE so
-- the cooldown, wallet/user caps and global budget are evaluated serially.
CREATE TABLE IF NOT EXISTS debro_direct.faucet_claim_lock (
  id integer PRIMARY KEY
);

INSERT INTO debro_direct.faucet_claim_lock (id)
SELECT 1
WHERE NOT EXISTS (SELECT 1 FROM debro_direct.faucet_claim_lock WHERE id = 1);
