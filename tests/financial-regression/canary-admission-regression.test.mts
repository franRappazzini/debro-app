import assert from "node:assert/strict";
import { test } from "node:test";
import { openCanaryStorage } from "../../lib/transactions/canary-storage.mts";
import { appId, createDatabase, enroll, fixtureOrder, key, makePacket, now } from "./fixtures.mts";

const enabled = Boolean(process.env.DEBRO_TEST_POSTGRES_SOCKET);

test("admission verifies an expired obligation before releasing it", { skip: !enabled }, async t => {
  const db = await createDatabase("admission");
  t.after(() => db.close());
  await db.apply();
  await enroll(db.sql);
  let time = now;
  const storage = await openCanaryStorage(db.sql, appId, () => time);
  const wallet = key(5);

  const firstPacket = makePacket([key(2), wallet]);
  const first = fixtureOrder({ wallet, spendAccount: key(34), packet: firstPacket.packet,
    messageCommitment: firstPacket.messageCommitment, providerRequestId: "first-request" });
  const firstReview = await storage.saveReview(first.order, "first-order");
  await storage.reserveApproved(first.owner, firstReview.operationId, firstReview.commitment, first.balance, first.simulation);

  // The approval JSON is runtime-writable and the seal is only checked for
  // membership on this path. The obligation must be verified, not expired.
  await db.sql`
    UPDATE debro_transactions.intents
    SET approval = jsonb_set(approval, '{terms,parent}', ${db.sql.json({ budgetAtoms: "999999999" })})
    WHERE id = ${firstReview.operationId}
  `;
  time = now + 60_000;
  const secondPacket = makePacket([key(2), wallet], key(7));
  const second = fixtureOrder({ wallet, spendAccount: key(35), packet: secondPacket.packet,
    messageCommitment: secondPacket.messageCommitment, providerRequestId: "second-request", clock: time });
  const secondReview = await storage.saveReview(second.order, "second-order");
  await assert.rejects(
    storage.reserveApproved(second.owner, secondReview.operationId, secondReview.commitment, second.balance, second.simulation),
    /changed-canary-approval|unresolved-wallet-operation/u,
  );
  const [firstIntent] = await db.sql`
    SELECT status, reservation FROM debro_transactions.intents WHERE id = ${firstReview.operationId}
  `;
  assert.deepEqual(firstIntent, { status: "prepared", reservation: "held" });
});
