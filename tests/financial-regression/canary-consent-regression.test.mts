import assert from "node:assert/strict";
import { test } from "node:test";
import { openCanaryStorage } from "../../lib/transactions/canary-storage.mts";
import { appId, createDatabase, enroll, fixtureOrder, key, makePacket, now } from "./fixtures.mts";

const enabled = Boolean(process.env.DEBRO_TEST_POSTGRES_SOCKET);

test("held reads do not trust a mutable approval parent budget over the sealed reservation", { skip: !enabled }, async t => {
  const db = await createDatabase("ledger");
  t.after(() => db.close());
  await db.apply();
  await enroll(db.sql);
  const storage = await openCanaryStorage(db.sql, appId, () => now);
  const wallet = key(3);
  const spendAccount = key(30);
  const { packet, messageCommitment } = makePacket([key(2), wallet]);
  const fixture = fixtureOrder({ wallet, spendAccount, packet, messageCommitment, providerRequestId: "ledger-request" });
  const review = await storage.saveReview(fixture.order, "ledger-order");
  await storage.reserveApproved(fixture.owner, review.operationId, review.commitment, fixture.balance, fixture.simulation);
  const scope = { environment: "gecko-mainnet" as const, network: "mainnet" as const, account: spendAccount, observedAt: now };
  assert.equal(await storage.heldAtoms(scope), "1000000");

  // Runtime-writable JSON is not consent. A changed parent budget must never
  // increase the held amount above the append-only sealed projection.
  await db.sql`
    UPDATE debro_transactions.intents
    SET approval = jsonb_set(approval, '{terms,parent}', ${db.sql.json({ budgetAtoms: "999999999" })})
    WHERE id = ${review.operationId}
  `;
  assert.equal(await storage.heldAtoms(scope), "1000000");
});

test("a release path verifies consent before mutating an expired intent", { skip: !enabled }, async t => {
  const db = await createDatabase("release");
  t.after(() => db.close());
  await db.apply();
  await enroll(db.sql);
  let time = now;
  const storage = await openCanaryStorage(db.sql, appId, () => time);
  const wallet = key(4);
  const spendAccount = key(32);
  const { packet, messageCommitment } = makePacket([key(2), wallet]);
  const fixture = fixtureOrder({ wallet, spendAccount, packet, messageCommitment, providerRequestId: "release-request" });
  const review = await storage.saveReview(fixture.order, "release-order");
  await storage.reserveApproved(fixture.owner, review.operationId, review.commitment, fixture.balance, fixture.simulation);

  time = now + 60_000;
  // The review payload is mutable storage. Breaking it must fail closed
  // without first releasing the still-held obligation.
  await db.sql`
    UPDATE debro_transactions.canary_reviews
    SET payload = jsonb_set(payload, '{slippageBps}', '99')
    WHERE id = ${review.operationId}
  `;
  await assert.rejects(storage.operation(fixture.owner, review.operationId), /changed-canary-review/u);
  const [row] = await db.sql`
    SELECT status, reservation FROM debro_transactions.intents WHERE id = ${review.operationId}
  `;
  assert.deepEqual(row, { status: "prepared", reservation: "held" });
});
