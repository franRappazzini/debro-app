import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import { findAssociatedTokenPda } from "@solana-program/token";
import { address } from "@solana/kit";
import {
  distributorHasInventory, hasEnoughSol, recipientNeedsAccounts, verifyMintFacts,
} from "../lib/debro-direct/faucet/inventory-rules.mts";
import {
  FAUCET_DECIMALS, FAUCET_SOL_LAMPORTS, FAUCET_TOKEN_PROGRAM, FAUCET_TOKENS,
  FORBIDDEN_MINT_AUTHORITY, MIN_DISTRIBUTOR_LAMPORTS,
} from "../lib/debro-direct/faucet/amounts.mts";
import { base58Decode, base58Encode } from "../lib/debro-direct/address.mts";
import { resolve as resolveServerOnly } from "./fixtures/server-only-loader.mjs";

registerHooks({ resolve: resolveServerOnly });
const { InvalidRecipientAccountError, readFaucetRecipientAccounts } =
  await import("../lib/debro-direct/faucet/inventory.mts");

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
  assert.ok(MIN_DISTRIBUTOR_LAMPORTS > FAUCET_SOL_LAMPORTS, "the floor reserves the native payout plus costs");
  assert.equal(hasEnoughSol(MIN_DISTRIBUTOR_LAMPORTS), true);
  assert.equal(hasEnoughSol(MIN_DISTRIBUTOR_LAMPORTS - BigInt(1)), false);
  assert.equal(hasEnoughSol(BigInt(10_000_000)), false, "the old token-only floor no longer suffices");
});

test("server inventory checks Devnet genesis and never submits a transaction", () => {
  const source = readFileSync(new URL("../lib/debro-direct/faucet/inventory.mts", import.meta.url), "utf8");
  assert.match(source, /assertDevnetRpc\(rpc\)/u);
  assert.match(source, /getTokenAccountsStatus/u);
  assert.doesNotMatch(source, /sendTransaction|signAndSendTransaction|requestAirdrop|signTransaction/u);
  assert.doesNotMatch(source, /api\.mainnet|solana:mainnet/u);
});

const inventoryRecipient = base58Encode(new Uint8Array(32).fill(22));
const inventoryStranger = base58Encode(new Uint8Array(32).fill(44));
const inventorySystemProgram = "11111111111111111111111111111111";

function encodedTokenAccount(mint: string, owner: string, state = 1): [string, string] {
  const bytes = Buffer.alloc(165);
  Buffer.from(base58Decode(mint)!).copy(bytes, 0);
  Buffer.from(base58Decode(owner)!).copy(bytes, 32);
  bytes[108] = state;
  return [bytes.toString("base64"), "base64"];
}

async function canonicalAta(mint: string) {
  const [ata] = await findAssociatedTokenPda({
    owner: address(inventoryRecipient), tokenProgram: address(FAUCET_TOKEN_PROGRAM), mint: address(mint),
  });
  return ata;
}

function inventoryRpc(accounts: ReadonlyMap<string, unknown>) {
  return {
    getAccountInfo: (key: string) => ({
      send: async () => ({ context: { slot: 1 }, value: accounts.get(String(key)) ?? null }),
    }),
  } as unknown as Parameters<typeof readFaucetRecipientAccounts>[0];
}

test("recipient inventory reads only canonical ATAs and accepts a prefunded unallocated account", async () => {
  const atas = await Promise.all(FAUCET_TOKENS.map((token) => canonicalAta(token.mint)));
  const prefunded = {
    data: ["", "base64"] as [string, string], executable: false, lamports: BigInt(1),
    owner: inventorySystemProgram, space: BigInt(0),
  };
  const initialized = {
    data: encodedTokenAccount(FAUCET_TOKENS[1]!.mint, inventoryRecipient), executable: false,
    lamports: BigInt(1), owner: FAUCET_TOKEN_PROGRAM, space: BigInt(165),
  };
  const accounts = new Map<string, unknown>([[atas[0]!, prefunded], [atas[1]!, initialized]]);
  const result = await readFaucetRecipientAccounts(inventoryRpc(accounts), inventoryRecipient);
  assert.deepEqual(result.map((item) => item.derivedAddress), atas);
  assert.deepEqual(
    [result[0]!.exists, result[0]!.address, result[0]!.programAddress], [false, null, null],
  );
  assert.deepEqual(
    [result[1]!.exists, result[1]!.address, result[1]!.programAddress], [true, atas[1], FAUCET_TOKEN_PROGRAM],
  );

  const rejected: readonly [string, unknown, string][] = [
    ["wrong program owner", { ...initialized, owner: inventoryStranger }, "invalid-token-program"],
    ["system account with token data", { ...prefunded, data: ["AA==", "base64"], space: BigInt(1) }, "recipient-account-invalid"],
    ["executable system account", { ...prefunded, executable: true }, "recipient-account-invalid"],
    ["unfunded system account", { ...prefunded, lamports: BigInt(0) }, "recipient-account-invalid"],
    ["wrong token mint", { ...initialized, data: encodedTokenAccount(FAUCET_TOKENS[1]!.mint, inventoryRecipient) }, "recipient-account-invalid"],
    ["wrong token authority", { ...initialized, data: encodedTokenAccount(FAUCET_TOKENS[0]!.mint, inventoryStranger) }, "recipient-account-invalid"],
    ["uninitialized token state", { ...initialized, data: encodedTokenAccount(FAUCET_TOKENS[0]!.mint, inventoryRecipient, 0) }, "recipient-account-invalid"],
    ["malformed token data", { ...initialized, data: ["AA==", "base64"], space: BigInt(1) }, "recipient-account-invalid"],
  ];
  for (const [label, value, reason] of rejected) {
    await assert.rejects(
      () => readFaucetRecipientAccounts(inventoryRpc(new Map([[atas[0]!, value]])), inventoryRecipient),
      (error: unknown) => error instanceof InvalidRecipientAccountError && error.reason === reason,
      label,
    );
  }
});
