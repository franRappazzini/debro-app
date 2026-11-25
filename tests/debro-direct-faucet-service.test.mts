import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  handleFaucetClaim, type ClaimInput,
} from "../lib/debro-direct/faucet/service.mts";
import { authorizeRecipient } from "../lib/debro-direct/faucet/access-rules.mts";
import { createTestClaimStore, DEFAULT_CLAIM_POLICY } from "../lib/debro-direct/faucet/policy.mts";
import type { FaucetConfigResult } from "../lib/debro-direct/faucet/gates.mts";
import type { FaucetInventoryDTO } from "../lib/debro-direct/faucet/inventory-rules.mts";

const wallet = "F32MTtH3AUvN3tkC4ubCFqzzNiYUbp2vw2ZdWmJ8RRVf";
const other = "976z3xF7CaYHm5ayY1sPSVDKH8RS48jAji12sGdeq3e8";
const now = 1_800_000_000_000;
const configured: FaucetConfigResult = {
  ok: true,
  config: { distributor: other, policy: DEFAULT_CLAIM_POLICY },
};
const inventory: FaucetInventoryDTO = {
  genesisHash: "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
  mintsVerified: true, inventorySufficient: true, solSufficient: true,
  missingRecipientAccounts: true, distributorBalanceLamports: "100000000",
};
const allowAccess = async (token: string | undefined, recipient: unknown) =>
  authorizeRecipient({ userId: token === "valid" ? "did:privy:synthetic-a" : null, wallets: [wallet], wallet: recipient });

function input(over: Partial<ClaimInput> = {}): ClaimInput {
  return {
    token: "valid", wallet, idempotencyKey: "claim-key-abcdef123456", now,
    config: configured, store: createTestClaimStore(),
    access: allowAccess, inventory: async () => inventory,
    policy: DEFAULT_CLAIM_POLICY,
    ...over,
  };
}

test("disabled configuration stops before authentication or any payout path", async () => {
  let accessCalls = 0;
  let inventoryCalls = 0;
  const result = await handleFaucetClaim(input({
    config: { ok: false, reason: "disabled" },
    access: async () => { accessCalls += 1; return { ok: false, reason: null, userId: null, wallet: null }; },
    inventory: async () => { inventoryCalls += 1; return inventory; },
  }));
  assert.deepEqual(result, { ok: false, code: "disabled" });
  assert.equal(accessCalls, 0);
  assert.equal(inventoryCalls, 0);
});

test("unauthenticated, unassociated and invalid recipients are rejected", async () => {
  const cases = [
    [{ token: undefined }, "unauthenticated"],
    [{ wallet: other }, "unauthorized-wallet"],
    [{ wallet: "not-an-address" }, "invalid-wallet"],
  ] as const;
  for (const [over, expected] of cases) {
    assert.deepEqual(await handleFaucetClaim(input(over)), { ok: false, code: expected });
  }
});

test("no persistent store blocks a claim even with every other gate satisfied", async () => {
  assert.deepEqual(await handleFaucetClaim(input({ store: null })), { ok: false, code: "claim-store-unavailable" });
});

test("cooldown, inventory, SOL and RPC failures are surfaced distinctly", async () => {
  const store = createTestClaimStore();
  await store.insertIfAbsent({
    idempotencyKey: "old-key-abcdef123456", wallet, userId: "did:privy:synthetic-a",
    createdAt: now - 1000, status: "confirmed", signature: "sig",
  });
  assert.deepEqual(await handleFaucetClaim(input({ store })), { ok: false, code: "cooldown" });
  assert.deepEqual(await handleFaucetClaim(input({ inventory: async () => ({ error: "rpc" }) })),
    { ok: false, code: "rpc-failure" });
  assert.deepEqual(await handleFaucetClaim(input({ inventory: async () => ({ ...inventory, mintsVerified: false }) })),
    { ok: false, code: "mint-verification-failed" });
  assert.deepEqual(await handleFaucetClaim(input({ inventory: async () => ({ ...inventory, inventorySufficient: false }) })),
    { ok: false, code: "inventory-exhausted" });
  assert.deepEqual(await handleFaucetClaim(input({ inventory: async () => ({ ...inventory, solSufficient: false }) })),
    { ok: false, code: "insufficient-distributor-sol" });
});

test("an otherwise eligible claim still stops at the activation gate with no broadcast", async () => {
  const store = createTestClaimStore();
  const first = await handleFaucetClaim(input({ store }));
  assert.deepEqual(first, { ok: false, code: "distribution-not-activated" });
  const replay = await handleFaucetClaim(input({ store }));
  assert.deepEqual(replay, { ok: false, code: "distribution-not-activated" });
  assert.equal((await store.list()).length, 0, "no persisted claim was created");
});

test("no faucet module or route can sign, send, airdrop or import an authority key", () => {
  const paths = [
    "lib/debro-direct/faucet/amounts.mts", "lib/debro-direct/faucet/policy.mts",
    "lib/debro-direct/faucet/gates.mts", "lib/debro-direct/faucet/service.mts",
    "lib/debro-direct/faucet/inventory.mts", "lib/debro-direct/faucet/access.mts",
    "app/api/debro-direct/faucet/claim/route.ts", "app/api/debro-direct/faucet/status/route.ts",
  ];
  for (const path of paths) {
    const source = readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
    assert.doesNotMatch(source, /signAndSendTransaction\(|sendTransaction\(|requestAirdrop\(|confirmTransaction\(/u, path);
    assert.doesNotMatch(source, /process\.env\.[A-Z_]*DISTRIBUTOR_KEY/u, path);
    assert.doesNotMatch(source, /api\.mainnet|solana:mainnet/u, path);
  }
});
