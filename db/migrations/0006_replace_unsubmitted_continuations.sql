BEGIN;

DROP INDEX debro_transactions.canary_single_investment_continuation;

CREATE UNIQUE INDEX canary_one_dispatchable_continuation
  ON debro_transactions.intents ((approval #>> '{terms,leg,fundingId}'))
  WHERE approval #>> '{terms,leg,kind}' = 'investment'
    AND (attempt_id IS NOT NULL OR status <> 'expired');

COMMIT;
