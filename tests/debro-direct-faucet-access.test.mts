import assert from "node:assert/strict";
import test from "node:test";
import { authorizeRecipient } from "../lib/debro-direct/faucet/access-rules.mts";

const wallet = "F32MTtH3AUvN3tkC4ubCFqzzNiYUbp2vw2ZdWmJ8RRVf";
const other = "976z3xF7CaYHm5ayY1sPSVDKH8RS48jAji12sGdeq3e8";

test("only a wallet associated with the verified user can receive tokens", () => {
  assert.deepEqual(authorizeRecipient({ userId: "did:privy:synthetic-a", wallets: [wallet, other], wallet }), {
    ok: true, reason: null, userId: "did:privy:synthetic-a", wallet,
  });
  assert.equal(authorizeRecipient({ userId: "did:privy:synthetic-a", wallets: [other], wallet }).reason, "unauthorized-wallet");
  assert.equal(authorizeRecipient({ userId: "did:privy:synthetic-a", wallets: [], wallet }).reason, "unauthorized-wallet");
  assert.equal(authorizeRecipient({ userId: null, wallets: [wallet], wallet }).reason, "unauthenticated");
  assert.equal(authorizeRecipient({ userId: "u", wallets: [wallet], wallet: "not-an-address" }).reason, "invalid-wallet");
  assert.equal(authorizeRecipient({ userId: "u", wallets: null, wallet }).reason, "unauthorized-wallet");
});
