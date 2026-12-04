BEGIN;

-- One row per environment and Jupiter main-bucket quota scope.
-- Contains only admission times, anonymous leases, and bucket headroom.
CREATE TABLE debro_transactions.jupiter_main_quota (
  scope text PRIMARY KEY,
  state jsonb NOT NULL
);

COMMIT;
