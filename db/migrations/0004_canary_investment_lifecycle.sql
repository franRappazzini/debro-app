BEGIN;

ALTER TABLE debro_transactions.intents
  ADD COLUMN canary_policy text,
  ADD COLUMN canary_review_id uuid REFERENCES debro_transactions.canary_reviews(id),
  ALTER COLUMN exposure_microdollars DROP NOT NULL,
  ADD CONSTRAINT canary_accounting_profile CHECK (
    (canary_policy IS NULL AND canary_review_id IS NULL AND exposure_microdollars IS NOT NULL)
    OR (canary_policy IS NOT NULL AND canary_review_id IS NOT NULL AND canary_review_id = id
      AND exposure_microdollars IS NULL AND approval IS NOT NULL)
  ),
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
          AND coalesce(length(signer_slots ->> 1) BETWEEN 64 AND 88, false)))
      AND (signer_slots ->> 0 IS NULL OR (signer_slots ->> 0) IS NOT DISTINCT FROM signature)
    ))
  );

CREATE UNIQUE INDEX canary_one_unresolved
  ON debro_transactions.intents (wallet) WHERE canary_policy IS NOT NULL AND reservation = 'held';

COMMIT;
