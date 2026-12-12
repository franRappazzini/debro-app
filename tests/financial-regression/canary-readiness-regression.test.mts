import assert from "node:assert/strict";
import { test } from "node:test";
import { assertCanarySchema } from "../../lib/transactions/canary-storage.mts";
import { createDatabase, enroll } from "./fixtures.mts";

const enabled = Boolean(process.env.DEBRO_TEST_POSTGRES_SOCKET);

test("readiness rejects a runtime that can create triggers on canary reviews", { skip: !enabled }, async t => {
  const db = await createDatabase("readiness");
  t.after(() => db.close());
  await db.apply();
  await enroll(db.sql);
  const role = `fin_runtime_${process.pid}`;
  await db.sql.unsafe(`CREATE ROLE ${role}`);
  try {
    await db.sql.begin(async tx => {
      await tx.unsafe(`GRANT USAGE ON SCHEMA debro_transactions TO ${role}`);
      await tx.unsafe(`GRANT SELECT, INSERT, UPDATE ON debro_transactions.jupiter_managed_orders TO ${role}`);
      await tx.unsafe(`GRANT SELECT, INSERT, UPDATE ON debro_transactions.jupiter_main_quota TO ${role}`);
      await tx.unsafe(`GRANT SELECT, INSERT ON debro_transactions.canary_approval_seals TO ${role}`);
      await tx.unsafe(`GRANT SELECT, INSERT ON debro_transactions.canary_finalized_receipts TO ${role}`);
      await tx.unsafe(`GRANT SELECT ON debro_transactions.canary_legacy_provenance TO ${role}`);
      await tx.unsafe(`GRANT SELECT, INSERT ON debro_transactions.canary_reviews TO ${role}`);
      // A trigger on the review table can rewrite or exfiltrate the very rows
      // that authenticate consent, so readiness must reject this grant.
      await tx.unsafe(`GRANT TRIGGER ON debro_transactions.canary_reviews TO ${role}`);
      await tx.unsafe(`SET LOCAL ROLE ${role}`);
      await assert.rejects(assertCanarySchema(tx, true), /canary-consent-grants-required/u);
    });
  } finally {
    await db.sql.unsafe(`DROP OWNED BY ${role}`).catch(() => {});
    await db.sql.unsafe(`DROP ROLE IF EXISTS ${role}`);
  }
});
