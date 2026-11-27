import assert from "node:assert/strict";
import test from "node:test";
import { generateKeyPair, signBytes } from "@solana/kit";
import {
  describeMessageDifference, inspectSignedWire,
} from "../lib/debro-direct/wire.mts";
import { classifySignResult } from "../lib/debro-direct/wallet/contract.mts";
import { logWalletSignDiagnostic } from "../lib/debro-direct/wallet/diagnostics.mts";
import { base58Encode } from "../lib/debro-direct/address.mts";
import { makeUnsignedFixture, fixtureBlockhash, fixtureMaker } from "./fixtures/debro-direct.mts";

async function signFixture() {
  const { privateKey, publicKey } = await generateKeyPair();
  const raw = await crypto.subtle.exportKey("raw", publicKey);
  // Use the library encoder so leading-zero public keys keep their "1" prefix.
  const address = base58Encode(new Uint8Array(raw));
  const unsigned = await makeUnsignedFixture(address);
  const message = unsigned.bytes.subarray(65);
  const signature = await signBytes(privateKey, message);
  const wire = Uint8Array.from(unsigned.bytes);
  wire.set(signature, 1);
  return { unsigned, signature, wire, address, message };
}

/** Minimal local shortvec reader for locating fixture fields (test data only). */
function compact(bytes: Uint8Array, offset: number) {
  let value = 0;
  let shift = 0;
  let index = offset;
  for (;;) {
    const byte = bytes[index]!;
    value += (byte & 0x7f) * 2 ** shift;
    index += 1;
    if ((byte & 0x80) === 0) return { value, next: index };
    shift += 7;
  }
}

function flipInstructionData(wire: Uint8Array): Uint8Array {
  const message = wire.subarray(65);
  const accounts = compact(message, 4);
  let cursor = accounts.next + accounts.value * 32 + 32;
  const instructions = compact(message, cursor);
  cursor = instructions.next;
  let dataEnd = cursor;
  for (let index = 0; index < instructions.value; index += 1) {
    cursor += 1;
    const accountCount = compact(message, cursor);
    cursor = accountCount.next + accountCount.value;
    const dataLength = compact(message, cursor);
    cursor = dataLength.next + dataLength.value;
    dataEnd = cursor;
  }
  const result = Uint8Array.from(wire);
  result[65 + dataEnd - 1] ^= 1;
  return result;
}

test("a prepared v0 transaction signed without changes is accepted after verification", async () => {
  const fixture = await signFixture();
  const outcome = await classifySignResult(fixture.wire, fixture.unsigned.bytes, fixture.address);
  assert.equal(outcome.status, "verified", outcome.message);
  assert.deepEqual([...outcome.signed!], [...fixture.wire]);
  assert.equal(outcome.diagnostic?.messageDiff?.category, "none");
});

test("each observed mutation category is identified without emitting values", async () => {
  const fixture = await signFixture();
  const message = Uint8Array.from(fixture.message);
  const accounts = compact(message, 4);
  const accountStart = accounts.next;
  const blockhashStart = accountStart + accounts.value * 32;
  const instructionCount = compact(message, blockhashStart + 32);
  let cursor = instructionCount.next;
  let dataEnd = cursor;
  for (let index = 0; index < instructionCount.value; index += 1) {
    cursor += 1;
    const accountCount = compact(message, cursor);
    cursor = accountCount.next + accountCount.value;
    const dataLength = compact(message, cursor);
    cursor = dataLength.next + dataLength.value;
    dataEnd = cursor;
  }
  const dataByte = dataEnd - 1;

  const blockhash = Uint8Array.from(message);
  blockhash[blockhashStart] ^= 1;
  assert.equal(describeMessageDifference(fixture.message, blockhash).category, "recent-blockhash");

  const payer = Uint8Array.from(message);
  payer[accountStart] ^= 1;
  assert.equal(describeMessageDifference(fixture.message, payer).category, "fee-payer");

  const otherKey = Uint8Array.from(message);
  otherKey[accountStart + 32] ^= 1;
  assert.equal(describeMessageDifference(fixture.message, otherKey).category, "account-keys");

  const data = Uint8Array.from(message);
  data[dataByte] ^= 1;
  assert.equal(describeMessageDifference(fixture.message, data).category, "instruction-data");
  assert.equal(describeMessageDifference(fixture.message, data).firstDifferentInstructionIndex, 0);
  assert.equal(describeMessageDifference(fixture.message, data).instructionDataMatches, false);

  const instructionCountChanged = Uint8Array.from([...message.subarray(0, instructionCount.next - 1), 0, 0]);
  assert.equal(describeMessageDifference(fixture.message, instructionCountChanged).category, "instruction-count");

  const version = Uint8Array.from(message);
  version[0] = 0;
  assert.equal(describeMessageDifference(fixture.message, version).category, "version");
  assert.equal(describeMessageDifference(fixture.message, version).versionMatches, false);

  const lookup = Uint8Array.from([...message.subarray(0, message.length - 1), 1,
    ...new Uint8Array(32).fill(7), 0, 0]);
  assert.equal(describeMessageDifference(fixture.message, lookup).category, "lookup-section");

  const lookupAddress = Uint8Array.from([...message.subarray(0, message.length - 1), 1,
    ...new Uint8Array(32).fill(8), 0, 0]);
  const lookupDiff = describeMessageDifference(lookup, lookupAddress);
  assert.equal(lookupDiff.category, "lookup-section");
  assert.equal(lookupDiff.lookupAddressesMatch, false);
});

test("a wallet-modified message is rejected and its component category is recorded", async () => {
  const fixture = await signFixture();
  const modified = flipInstructionData(fixture.wire);
  const outcome = await classifySignResult(modified, fixture.unsigned.bytes, fixture.address);
  assert.equal(outcome.status, "error");
  assert.equal(outcome.code, "message-mismatch");
  assert.equal(outcome.signed, undefined);
  assert.equal(outcome.diagnostic?.messageDiff?.category, "instruction-data");
  assert.equal(outcome.diagnostic?.messageDiff?.firstDifferentInstructionIndex, 0);
});

test("a re-encoded one-byte signature count fails closed as non-canonical", async () => {
  const fixture = await signFixture();
  const nonCanonical = new Uint8Array(2 + 64 + fixture.message.length);
  nonCanonical[0] = 0x81;
  nonCanonical[1] = 0;
  nonCanonical.set(fixture.signature, 2);
  nonCanonical.set(fixture.message, 66);
  const inspection = inspectSignedWire(nonCanonical, fixture.unsigned.bytes);
  assert.equal(inspection.reason, "signature-count-encoding");
  const outcome = await classifySignResult(nonCanonical, fixture.unsigned.bytes, fixture.address);
  assert.equal(outcome.code, "non-canonical-message");
  assert.equal(outcome.signed, undefined);
});

test("structural diff diagnostics expose categories and counts, never values", async () => {
  const fixture = await signFixture();
  const modified = flipInstructionData(fixture.wire);
  const outcome = await classifySignResult(modified, fixture.unsigned.bytes, fixture.address);
  const lines: string[] = [];
  const original = console.warn;
  console.warn = (line: string) => { lines.push(line); };
  try {
    logWalletSignDiagnostic(outcome.code ?? "wallet-error", outcome.diagnostic ?? null);
  } finally {
    console.warn = original;
  }
  assert.equal(lines.length, 1);
  const line = lines[0]!;
  const entry = JSON.parse(line);
  assert.equal(entry.event, "debro_direct_wallet_sign_response");
  assert.equal(entry.code, "message-mismatch");
  assert.equal(entry.messageDiffCategory, "instruction-data");
  assert.equal(entry.diffInstructionDataMatches, false);
  assert.equal(typeof entry.diffFirstInstructionIndex, "number");
  assert.equal(typeof entry.diffInstructionCountMatches, "boolean");
  assert.equal(line.includes(fixtureMaker), false);
  assert.equal(line.includes(fixtureBlockhash), false);
  assert.equal(line.includes(Buffer.from(fixture.signature).toString("base64")), false);
  assert.equal(line.includes(Buffer.from(fixture.signature).toString("hex")), false);
  assert.equal(line.includes(Buffer.from(fixture.message).toString("base64")), false);
  assert.equal(line.includes(Buffer.from(fixture.message).toString("hex")), false);
});
