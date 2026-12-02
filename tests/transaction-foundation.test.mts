import { test } from "node:test";
import assert from "node:assert/strict";
import { assertWalletEligible } from "../lib/transactions/wallet.mts";
import { transitionIntent, type TransactionIntent } from "../lib/transactions/intent.mts";
import { normalizeJupiterOrder } from "../lib/transactions/jupiter-contract.mts";

test("wallet eligibility requires identity, chain, v0 capability and explicit approval", () => {
  const input = { authenticatedUserId: "user", verifiedAssociatedAddresses: ["wallet"], selectedAddress: "wallet",
    wallet: { address: "wallet", chains: ["solana:devnet"], features: { "solana:signTransaction": {
      signTransaction() {}, supportedTransactionVersions: [0],
    } } }, chain: "solana:devnet", explicitlyApproved: true };
  assert.doesNotThrow(() => assertWalletEligible(input));
  assert.throws(() => assertWalletEligible({ ...input, authenticatedUserId: null }));
  assert.throws(() => assertWalletEligible({ ...input, selectedAddress: "other" }));
  assert.throws(() => assertWalletEligible({ ...input, chain: "solana:mainnet" }));
  assert.throws(() => assertWalletEligible({ ...input, explicitlyApproved: false }));
  assert.throws(() => assertWalletEligible({ ...input, wallet: { ...input.wallet, features: {
    "solana:signTransaction": { signTransaction() {}, supportedTransactionVersions: [1] },
  } } }));
});

test("Jupiter quote normalization fails closed for unsupported and malformed orders", () => {
  const quote = { router: "metis", requestId: "request", inputMint: "a", outputMint: "b", inAmount: "1",
    outAmount: "2", otherAmountThreshold: "1", transaction: null };
  assert.equal(normalizeJupiterOrder(quote, 1).eligibleForExecution, false);
  assert.throws(() => normalizeJupiterOrder({ ...quote, router: "unknown" }, 1));
  assert.throws(() => normalizeJupiterOrder({ ...quote, inAmount: "1.0" }, 1));
  assert.throws(() => normalizeJupiterOrder({ ...quote, otherAmountThreshold: "3" }, 1));
  assert.throws(() => normalizeJupiterOrder({ ...quote, transaction: "abc", transactionVersion: 1 }, 1));
  assert.throws(() => normalizeJupiterOrder({ ...quote, expireAt: "1970-01-01T00:00:00Z" }, 1));
});

test("intent transitions enforce ownership, commitment, expiry, and finality", () => {
  const intent: TransactionIntent = { id: "id", userId: "user", wallet: "wallet", network: "mainnet",
    operation: "swap", inputMint: "a", outputMint: "b", inputAtoms: "1", quotedOutputAtoms: "2",
    minimumOutputAtoms: "1", slippageBps: 1, maxPriceImpactBps: 1, fees: [], providerRequestId: "request",
    messageCommitment: "hash", blockhash: "blockhash", lastValidBlockHeight: "3", expiresAt: 100,
    status: "prepared", createdAt: 1, updatedAt: 1 };
  assert.throws(() => transitionIntent(intent, "other", "wallet", "signing", 2, "hash"));
  assert.throws(() => transitionIntent(intent, "user", "wallet", "signing", 2, "changed"));
  assert.throws(() => transitionIntent(intent, "user", "wallet", "pending", 2, "hash"));
  assert.throws(() => transitionIntent(intent, "user", "wallet", "signing", 100, "hash"));
  const signing = transitionIntent(intent, "user", "wallet", "signing", 2, "hash");
  const pending = transitionIntent(signing, "user", "wallet", "pending", 3, "hash");
  assert.equal(transitionIntent(pending, "user", "wallet", "finalized", 101, "hash").status, "finalized");
});
