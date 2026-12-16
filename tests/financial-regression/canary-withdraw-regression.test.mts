import assert from "node:assert/strict";
import { test } from "node:test";
import { openCanaryStorage } from "../../lib/transactions/canary-storage.mts";
import { appId, createDatabase, enroll, fixtureOrder, key, makePacket, now } from "./fixtures.mts";

const enabled = Boolean(process.env.DEBRO_TEST_POSTGRES_SOCKET);

test("withdraw preflight sees unresolved reservations and releases only unclaimed expired ones", { skip: !enabled }, async t => {
  const db = await createDatabase("withdraw");
  t.after(() => db.close());
  await db.apply();
  await enroll(db.sql);
  let time = now;
  const storage = await openCanaryStorage(db.sql, appId, () => time);
  const wallet = key(5);
  assert.equal(await storage.hasHeldReservations(wallet), false);

  const packet = makePacket([key(2), wallet]);
  const fixture = fixtureOrder({ wallet, spendAccount: key(34), packet: packet.packet,
    messageCommitment: packet.messageCommitment, providerRequestId: "withdraw-request", expiresAt: now + 1_000 });
  const review = await storage.saveReview(fixture.order, "withdraw-order");
  await storage.reserveApproved(fixture.owner, review.operationId, review.commitment, fixture.balance, fixture.simulation);

  assert.equal(await storage.hasHeldReservations(wallet), true);
  assert.equal(await storage.hasHeldReservations(key(6)), false);

  // An unclaimed reservation past its deadline is verified and released, so it
  // no longer blocks an independent transfer.
  time = now + 2_000;
  assert.equal(await storage.hasHeldReservations(wallet), false);
  const [row] = await db.sql`SELECT status, reservation FROM debro_transactions.intents WHERE id = ${review.operationId}`;
  assert.deepEqual(row, { status: "expired", reservation: "released" });
});
