BEGIN;

ALTER TABLE debro_transactions.intents
  DROP CONSTRAINT known_or_managed_submission,
  ADD CONSTRAINT known_or_managed_submission CHECK (
    (attempt_id IS NOT NULL OR (signature IS NULL AND signer_slots IS NULL))
    AND (attempt_id IS NULL OR signature IS NOT NULL OR signer_slots IS NOT NULL)
    AND (status NOT IN ('finalized', 'failed') OR signature IS NOT NULL)
    AND ((approval IS NOT NULL AND attempt_id IS NOT NULL) = (signer_slots IS NOT NULL))
    AND (signer_slots IS NULL OR (
      jsonb_typeof(signer_slots) = 'array'
      AND ((jsonb_array_length(signer_slots) = 3 AND coalesce(length(signer_slots ->> 2) BETWEEN 64 AND 88, false))
        OR (canary_policy IS NOT NULL AND jsonb_array_length(signer_slots) = 2
          AND coalesce(length(signer_slots ->> 1) BETWEEN 64 AND 88, false))
        OR (canary_policy IS NOT NULL AND approval #>> '{terms,profile}' = 'managed-swap-v0'
          AND jsonb_array_length(signer_slots) = 1 AND coalesce(length(signer_slots ->> 0) BETWEEN 64 AND 88, false)))
      AND (signer_slots ->> 0 IS NULL OR (signer_slots ->> 0) IS NOT DISTINCT FROM signature)
    ))
  );

CREATE UNIQUE INDEX canary_single_investment_continuation
  ON debro_transactions.intents ((approval #>> '{terms,leg,fundingId}'))
  WHERE approval #>> '{terms,leg,kind}' = 'investment';

COMMIT;
