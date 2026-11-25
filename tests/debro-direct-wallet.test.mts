import assert from "node:assert/strict";
import test from "node:test";
import {
  DIRECT_DEVNET_CAIP2,
  DIRECT_DEVNET_CHAIN,
  isDevnetChain,
  isDevnetGenesisHash,
  DIRECT_DEVNET_GENESIS_HASH,
} from "../lib/debro-direct/config.mts";
import {
  assertSignerMatches,
  assertWalletSupportsDevnet,
  classifySignResult,
  isUserRejection,
  selectSolanaWallet,
  type WalletCandidate,
} from "../lib/debro-direct/wallet/contract.mts";
import { makeUnsignedFixture } from "./fixtures/debro-direct.mts";

const one: WalletCandidate = {
  address: "F32MTtH3AUvN3tkC4ubCFqzzNiYUbp2vw2ZdWmJ8RRVf",
  source: "Phantom",
  chains: [DIRECT_DEVNET_CHAIN],
};
const two: WalletCandidate = {
  address: "976z3xF7CaYHm5ayY1sPSVDKH8RS48jAji12sGdeq3e8",
  source: "Privy",
  chains: [DIRECT_DEVNET_CHAIN],
};

test("wallet selection prefers an explicit choice, then the exact signer, then the most recent wallet", () => {
  assert.deepEqual(selectSolanaWallet([], one.address), { wallet: null, reason: "none" });
  assert.deepEqual(selectSolanaWallet([one, two], one.address), { wallet: one, reason: "matched-signer" });
  assert.deepEqual(selectSolanaWallet([one, two], undefined, two.address), { wallet: two, reason: "matched-preference" });
  assert.deepEqual(selectSolanaWallet([one, two]), { wallet: one, reason: "most-recent" });
});

test("authentication does not authorize signing a different address or a non-Devnet wallet", () => {
  assert.doesNotThrow(() => assertSignerMatches(one, one.address));
  assert.throws(() => assertSignerMatches(one, two.address), /SIGNER_MISMATCH/u);
  assert.doesNotThrow(() => assertWalletSupportsDevnet(one));
  assert.throws(
    () => assertWalletSupportsDevnet({ ...one, chains: ["solana:mainnet"] }),
    /UNSUPPORTED_NETWORK/u,
  );
  assert.equal(isDevnetChain(DIRECT_DEVNET_CHAIN), true);
  assert.equal(isDevnetChain(DIRECT_DEVNET_CAIP2), true);
  assert.equal(isDevnetChain("solana:mainnet"), false);
  assert.equal(isDevnetChain(undefined), false);
  assert.equal(isDevnetGenesisHash(DIRECT_DEVNET_GENESIS_HASH), true);
  assert.equal(isDevnetGenesisHash("wrong"), false);
});

test("rejected signatures and wallet errors are distinguished", () => {
  assert.equal(isUserRejection(new Error("User rejected the request")), true);
  assert.equal(isUserRejection({ name: "UserRejectedError" }), true);
  assert.equal(isUserRejection({ code: 4001 }), true);
  assert.equal(isUserRejection(new Error("network unavailable")), false);
  assert.equal(isUserRejection(null), false);
});

test("sign results follow the official Privy signTransaction response shape", async () => {
  const unsigned = await makeUnsignedFixture();
  const signed = Uint8Array.from(unsigned.bytes);
  signed.fill(0x33, 1, 65);
  const outcome = classifySignResult(signed, unsigned.bytes);
  assert.equal(outcome.status, "structurally-valid-unverified");
  assert.match(outcome.message, /NOT cryptographically verified/u);
  assert.equal(outcome.inspection?.cryptographicallyVerified, false);
  assert.equal(classifySignResult(new Uint8Array(64).fill(1), unsigned.bytes).status, "unsupported-wallet");
  assert.equal(classifySignResult(unsigned.bytes, unsigned.bytes).status, "error");
});
