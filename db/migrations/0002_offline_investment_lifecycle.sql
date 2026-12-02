BEGIN;

-- Migration 0001 used an unnamed table check. Locate it by its full set of
-- columns so unrelated status and accounting constraints remain in force.
DO $$
DECLARE existing_check name;
BEGIN
  SELECT conname INTO STRICT existing_check FROM pg_constraint
  WHERE conrelid = 'debro_transactions.intents'::regclass AND contype = 'c'
    AND pg_get_constraintdef(oid) LIKE '%(attempt_id IS NULL) = (signature IS NULL)%'
    AND pg_get_constraintdef(oid) LIKE '%(attempt_id IS NULL) = (submission_at_ms IS NULL)%';
  EXECUTE format('ALTER TABLE debro_transactions.intents DROP CONSTRAINT %I', existing_check);
END $$;

ALTER TABLE debro_transactions.intents
  ADD COLUMN approval jsonb,
  ADD COLUMN signer_slots jsonb,
  ADD COLUMN spend_atoms numeric(20,0),
  ADD COLUMN spend_account text,
  ADD CONSTRAINT attempt_timestamp_pair CHECK ((attempt_id IS NULL) = (submission_at_ms IS NULL)),
  ADD CONSTRAINT known_or_managed_submission CHECK (
    (attempt_id IS NOT NULL OR (signature IS NULL AND signer_slots IS NULL))
    AND (attempt_id IS NULL OR signature IS NOT NULL OR signer_slots IS NOT NULL)
    AND (status NOT IN ('finalized', 'failed') OR signature IS NOT NULL)
    AND ((approval IS NOT NULL AND attempt_id IS NOT NULL) = (signer_slots IS NOT NULL))
    AND (signer_slots IS NULL OR (
      jsonb_typeof(signer_slots) = 'array' AND jsonb_array_length(signer_slots) = 3
      AND coalesce(length(signer_slots ->> 2) BETWEEN 64 AND 88, false)
      AND (signer_slots ->> 0 IS NULL OR (signer_slots ->> 0) IS NOT DISTINCT FROM signature)
    ))
  ),
  ADD CONSTRAINT investment_reservation_approval CHECK (
    (approval IS NULL AND spend_atoms IS NULL AND spend_account IS NULL)
    OR (approval IS NOT NULL AND jsonb_typeof(approval) = 'object'
        AND spend_atoms IS NOT NULL AND spend_atoms BETWEEN 1 AND 18446744073709551615
        AND spend_account IS NOT NULL AND length(spend_account) BETWEEN 32 AND 44
        AND (approval #>> '{terms,operationId}') IS NOT DISTINCT FROM id::text
        AND (approval #>> '{terms,userId}') IS NOT DISTINCT FROM user_id
        AND (approval #>> '{terms,wallet}') IS NOT DISTINCT FROM wallet
        AND (approval #>> '{terms,network}') IS NOT DISTINCT FROM network
        AND (approval #>> '{terms,inputAtoms}') IS NOT DISTINCT FROM spend_atoms::text
        AND (approval #>> '{terms,messageCommitment}') IS NOT DISTINCT FROM message_commitment
        AND (approval #>> '{terms,providerRequestId}') IS NOT DISTINCT FROM provider_request_id)
  );

CREATE INDEX investment_reservations_by_account
  ON debro_transactions.intents (network, spend_account)
  WHERE spend_account IS NOT NULL AND reservation <> 'released';

COMMIT;
