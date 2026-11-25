import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  distributorHasInventory, hasEnoughSol, recipientNeedsAccounts, verifyMintFacts,
} from "../lib/debro-direct/faucet/inventory-rules.mts";
import { FAUCET_DECIMALS, FAUCET_TOKEN_PROGRAM, FAUCET_TOKENS, FORBIDDEN_MINT_AUTHORITY } from "../lib/debro-direct/faucet/amounts.mts";

const facts = {
  owner: FAUCET_TOKEN_PROGRAM, decimals: FAUCET_DECIMALS, initialized: true,
  authority: FORBIDDEN_MINT_AUTHORITY, supply: BigInt(2_000_000_000), freezeAuthority: null,
};
const status = (mint: string, balance: bigint | null, exists = true) => ({ mint, balance, exists });

test("mint facts reject wrong program, decimals, authority or uninitialized mint", () => {
  assert.equal(verifyMintFacts(facts), true);
  assert.equal(verifyMintFacts({ ...facts, owner: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb" }), false);
  assert.equal(verifyMintFacts({ ...facts, decimals: 9 }), false);
  assert.equal(verifyMintFacts({ ...facts, authority: "someone-else" }), false);
  assert.equal(verifyMintFacts({ ...facts, initialized: false }), false);
});

test("distributor inventory, SOL floor and missing recipient accounts", () => {
  const full = FAUCET_TOKENS.map((token) => status(token.mint, token.perClaimAtoms));
  assert.equal(distributorHasInventory(full), true);
  assert.equal(distributorHasInventory(full.map((item, index) => index === 0 ? status(item.mint, BigInt(1)) : item)), false);
  assert.equal(distributorHasInventory(full.map((item) => status(item.mint, null, false))), false);
  assert.equal(distributorHasInventory([]), false);
  assert.equal(recipientNeedsAccounts([status(FAUCET_TOKENS[0]!.mint, null, false), status(FAUCET_TOKENS[1]!.mint, BigInt(0))]), true);
  assert.equal(recipientNeedsAccounts(full), false);
  assert.equal(hasEnoughSol(BigInt(10_000_000)), true);
  assert.equal(hasEnoughSol(BigInt(9_999_999)), false);
});

test("server inventory checks Devnet genesis and never submits a transaction", () => {
  const source = readFileSync(new URL("../lib/debro-direct/faucet/inventory.mts", import.meta.url), "utf8");
  assert.match(source, /assertDevnetRpc\(rpc\)/u);
  assert.match(source, /getTokenAccountsStatus/u);
  assert.doesNotMatch(source, /sendTransaction|signAndSendTransaction|requestAirdrop|signTransaction/u);
  assert.doesNotMatch(source, /api\.mainnet|solana:mainnet/u);
});
