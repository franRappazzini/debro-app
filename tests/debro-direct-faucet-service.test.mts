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

test("disabled configuration and missing store still stop before any claim path", async () => {
  assert.deepEqual(await handleFaucetClaim(input({
    config: { ok: false, reason: "disabled" },
  })), { ok: false, code: "disabled" });
  assert.deepEqual(await handleFaucetClaim(input({ store: null })), {
    ok: false, code: "claim-store-unavailable",
  });
});

test("the public handler is hard-disabled even with a store and fully valid input", async () => {
  const store = createTestClaimStore();
  let accessCalls = 0;
  let inventoryCalls = 0;
  const result = await handleFaucetClaim(input({
    store,
    access: async (token, recipient) => {
      accessCalls += 1;
      return allowAccess(token, recipient);
    },
    inventory: async (recipient) => {
      inventoryCalls += 1;
      assert.equal(recipient, wallet);
      return inventory;
    },
  }));
  assert.deepEqual(result, { ok: false, code: "distribution-not-activated" });
  assert.deepEqual(await store.list(), [], "public path created no claim");
  assert.equal(accessCalls, 0, "public path performs no authentication work");
  assert.equal(inventoryCalls, 0, "public path performs no RPC work");
});

test("the unsafe snapshot plus policy evaluation path is gone from the service", () => {
  const service = readFileSync(new URL("../lib/debro-direct/faucet/service.mts", import.meta.url), "utf8");
  assert.doesNotMatch(service, /\.list\(\)/u, "no snapshot read remains");
  assert.doesNotMatch(service, /evaluateClaim/u, "no second policy evaluation remains");
  assert.match(service, /store\.reserve\(/u, "the sole reservation path is the atomic store");
  assert.match(service, /distribution-not-activated/u);
});

test("no faucet module or route can sign, send, airdrop or import an authority key", () => {
  const paths = [
    "lib/debro-direct/faucet/amounts.mts", "lib/debro-direct/faucet/policy.mts",
    "lib/debro-direct/faucet/gates.mts", "lib/debro-direct/faucet/service.mts",
    "lib/debro-direct/faucet/reservation-server.mts",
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
