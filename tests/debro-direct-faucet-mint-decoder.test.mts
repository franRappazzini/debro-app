import assert from "node:assert/strict";
import test from "node:test";
import { base58Decode } from "../lib/debro-direct/address.mts";
import {
  FAUCET_TOKEN_PROGRAM, FORBIDDEN_MINT_AUTHORITY,
} from "../lib/debro-direct/faucet/amounts.mts";
import {
  decodeMintAccount, verifyMintFacts,
} from "../lib/debro-direct/faucet/inventory-rules.mts";

const authority = FORBIDDEN_MINT_AUTHORITY;
const wrongAuthority = "4uQeVq2HbbPCuHk1inSUixj2Cpe4YnNymZniDDcDcDz";
const freezeWallet = "F32MTtH3AUvN3tkC4ubCFqzzNiYUbp2vw2ZdWmJ8RRVf";

function option(value: number): Buffer {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32LE(value);
  return bytes;
}
function key(address: string): Buffer {
  const bytes = base58Decode(address);
  assert.ok(bytes && bytes.length === 32, `fixture key ${address}`);
  return Buffer.from(bytes);
}
function mintAccount(over: {
  authorityOption?: number; authority?: string; freezeOption?: number; freezeAuthority?: string;
  supply?: bigint; decimals?: number; initialized?: boolean; owner?: string; length?: number; encoding?: string;
} = {}) {
  const bytes = Buffer.alloc(82);
  bytes.set(option(over.authorityOption ?? 1), 0);
  if (over.authorityOption !== 0) bytes.set(key(over.authority ?? authority), 4);
  bytes.writeBigUInt64LE(over.supply ?? BigInt(2_000_000_000), 36);
  bytes[44] = over.decimals ?? 6;
  bytes[45] = over.initialized === false ? 0 : 1;
  bytes.set(option(over.freezeOption ?? 0), 46);
  if (over.freezeOption === 1) bytes.set(key(over.freezeAuthority ?? freezeWallet), 50);
  const data = over.length === undefined ? bytes : over.length > 82
    ? Buffer.concat([bytes, Buffer.alloc(over.length - 82)])
    : bytes.subarray(0, over.length);
  return { owner: over.owner ?? FAUCET_TOKEN_PROGRAM, data: [data.toString("base64"), over.encoding ?? "base64"] };
}

test("valid 82-byte SPL mint decodes the COption authority, supply and decimals", () => {
  const facts = decodeMintAccount(mintAccount());
  assert.ok(facts);
  assert.equal(facts.owner, FAUCET_TOKEN_PROGRAM);
  assert.equal(facts.authority, authority);
  assert.equal(facts.supply, BigInt(2_000_000_000));
  assert.equal(facts.decimals, 6);
  assert.equal(facts.initialized, true);
  assert.equal(facts.freezeAuthority, null);
  assert.equal(verifyMintFacts(facts), true);
});

test("absent authority and malformed discriminators fail closed", () => {
  const absent = decodeMintAccount(mintAccount({ authorityOption: 0 }));
  assert.ok(absent);
  assert.equal(absent.authority, null);
  assert.equal(verifyMintFacts(absent), false);
  assert.equal(decodeMintAccount(mintAccount({ authorityOption: 2 })), null);
  assert.equal(decodeMintAccount(mintAccount({ authorityOption: 0xffffffff })), null);
  assert.equal(decodeMintAccount(mintAccount({ freezeOption: 2 })), null);
  assert.equal(decodeMintAccount(mintAccount({ freezeOption: 7 })), null);
});

test("wrong length, encoding and malformed account shapes are rejected", () => {
  assert.equal(decodeMintAccount(mintAccount({ length: 81 })), null);
  assert.equal(decodeMintAccount(mintAccount({ length: 83 })), null);
  assert.equal(decodeMintAccount(mintAccount({ encoding: "hex" })), null);
  assert.equal(decodeMintAccount({ owner: FAUCET_TOKEN_PROGRAM, data: [] }), null);
  assert.equal(decodeMintAccount({ owner: FAUCET_TOKEN_PROGRAM, data: ["not base64!"] }), null);
  assert.equal(decodeMintAccount(null), null);
  assert.equal(decodeMintAccount({ owner: 42, data: ["AA==", "base64"] }), null);
});

test("incorrect authority, program, decimals, initialization and freeze state are rejected", () => {
  const wrong = decodeMintAccount(mintAccount({ authority: wrongAuthority }));
  assert.ok(wrong);
  assert.equal(wrong.authority, wrongAuthority);
  assert.equal(verifyMintFacts(wrong), false);

  assert.equal(verifyMintFacts(decodeMintAccount(mintAccount({ owner: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb" }))!), false);
  assert.equal(verifyMintFacts(decodeMintAccount(mintAccount({ decimals: 9 }))!), false);
  assert.equal(verifyMintFacts(decodeMintAccount(mintAccount({ initialized: false }))!), false);
  assert.equal(verifyMintFacts(decodeMintAccount(mintAccount({ supply: BigInt(0) }))!), false);
  assert.equal(verifyMintFacts(decodeMintAccount(mintAccount({ freezeOption: 1 }))!), false);
});
