import assert from "node:assert/strict";
import { test } from "node:test";
import { openCanaryStorage } from "../../lib/transactions/canary-storage.mts";
import {
  appId, createDatabase, enroll, fixtureAddress, fixtureOrder, key, makePacket, now, signatureFor,
} from "./fixtures.mts";

const enabled = Boolean(process.env.DEBRO_TEST_POSTGRES_SOCKET);

test("the signing-to-pending claim binds signer slots to the approved packet", { skip: !enabled }, async t => {
  const db = await createDatabase("claim");
  t.after(() => db.close());
  await db.apply();
  await enroll(db.sql);
  const storage = await openCanaryStorage(db.sql, appId, () => now);
  const sponsor = fixtureAddress(20);
  const wallet = fixtureAddress(21);
  const spendAccount = key(30);
  const { packet, messageBytes, messageCommitment } = makePacket([sponsor, wallet]);
  const fixture = fixtureOrder({ wallet, spendAccount, packet, messageCommitment, providerRequestId: "claim-request" });
  const review = await storage.saveReview(fixture.order, "claim-order");
  await storage.reserveApproved(fixture.owner, review.operationId, review.commitment, fixture.balance, fixture.simulation);
  await storage.startSigning(fixture.owner, review.operationId, review.commitment);

  // A signature from a key that is not an approved signer must never be
  // recorded as the claimed pending submission.
  const unrelated = signatureFor(messageBytes, 22);
  await assert.rejects(
    storage.claimSubmission(fixture.owner, review.operationId, review.commitment, [null, unrelated]),
    /canary-submission-unavailable|invalid|unapproved/u,
  );
});

test("settlement re-verifies the approved recovery snapshot and claimed signature", { skip: !enabled }, async t => {
  const db = await createDatabase("recovery");
  t.after(() => db.close());
  await db.apply();
  await enroll(db.sql);
  const storage = await openCanaryStorage(db.sql, appId, () => now);
  const sponsor = fixtureAddress(20);
  const wallet = fixtureAddress(23);
  const spendAccount = key(33);
  const { packet, messageBytes, messageCommitment } = makePacket([sponsor, wallet]);
  const fixture = fixtureOrder({ wallet, spendAccount, packet, messageCommitment, providerRequestId: "recovery-request" });
  const review = await storage.saveReview(fixture.order, "recovery-order");
  await storage.reserveApproved(fixture.owner, review.operationId, review.commitment, fixture.balance, fixture.simulation);
  await storage.startSigning(fixture.owner, review.operationId, review.commitment);
  const claimed = signatureFor(messageBytes, 23);
  const claim = await storage.claimSubmission(fixture.owner, review.operationId, review.commitment, [null, claimed]);

  // The recovery target is RPC-supplied. It must be bound to the frozen
  // approved message, not merely to itself through its own digest.
  const forged = makePacket([sponsor, wallet], key(99));
  const target = { wallet, originalTransaction: forged.packet, submittedSlots: [null, claimed],
    firstSlot: "100", lastSlot: "200" };
  const progress = await storage.recoveryProgress(review.operationId, target);
  const settled = await storage.settle(review.operationId, claim.attemptId, null, null, target, progress.revision, {
    kind: "finalized-success", signature: claimed, slot: "150",
    inputDebitAtoms: "1000000", outputCreditAtoms: "286420",
  });
  assert.equal(settled, false);
});
