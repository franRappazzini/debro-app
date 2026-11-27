import assert from "node:assert/strict";
import test from "node:test";
import {
  base58Decode,
  base58Encode,
  isValidSolanaAddress,
} from "../lib/debro-direct/address.mts";
import {
  base64ToBytes,
  buildSignedWire,
  inspectSignedWire,
} from "../lib/debro-direct/wire.mts";
import { DIRECT_DSTOCK_MINT } from "../lib/debro-direct/config.mts";
import { formatAtomsDisplay, shortenAddress } from "../lib/debro-direct/view.mts";
import { makeUnsignedFixture } from "./fixtures/debro-direct.mts";

test("base58 helpers round-trip 32-byte addresses and reject malformed input", () => {
  const bytes = base58Decode(DIRECT_DSTOCK_MINT);
  assert.ok(bytes);
  assert.equal(bytes.length, 32);
  assert.equal(base58Encode(bytes), DIRECT_DSTOCK_MINT);
  assert.equal(isValidSolanaAddress(DIRECT_DSTOCK_MINT), true);
  assert.equal(isValidSolanaAddress("not-a-valid-address"), false);
  assert.equal(isValidSolanaAddress("0OIl"), false);
  assert.equal(isValidSolanaAddress(42), false);
});

test("a nonzero signature slot is structurally valid but never cryptographically claimed", async () => {
  const unsigned = await makeUnsignedFixture();
  const signed = Uint8Array.from(unsigned.bytes);
  signed.fill(0x11, 1, 65);
  const result = inspectSignedWire(signed, unsigned.bytes);
  assert.equal(result.kind, "structurally-valid");
  assert.equal(result.messageMatchesUnsigned, true);
  assert.equal(result.cryptographicallyVerified, false);
  assert.ok(result.signature && result.signature.length > 0);
  assert.equal(result.byteLength, unsigned.byteLength);
});

test("different arbitrary nonzero signature bytes receive the same unverified classification", async () => {
  const unsigned = await makeUnsignedFixture();
  const first = Uint8Array.from(unsigned.bytes);
  const second = Uint8Array.from(unsigned.bytes);
  first.fill(0x11, 1, 65);
  second.fill(0xab, 1, 65);
  const firstResult = inspectSignedWire(first, unsigned.bytes);
  const secondResult = inspectSignedWire(second, unsigned.bytes);
  assert.equal(firstResult.kind, secondResult.kind);
  assert.equal(firstResult.cryptographicallyVerified, false);
  assert.equal(secondResult.cryptographicallyVerified, false);
  assert.notEqual(firstResult.signature, secondResult.signature);
});

test("an empty signature slot and a tampered message are rejected", async () => {
  const unsigned = await makeUnsignedFixture();
  assert.equal(inspectSignedWire(unsigned.bytes, unsigned.bytes).kind, "invalid");
  const tampered = Uint8Array.from(unsigned.bytes);
  tampered.fill(0x11, 1, 65);
  tampered[tampered.length - 1] ^= 0xff;
  assert.equal(inspectSignedWire(tampered, unsigned.bytes).kind, "invalid");
});

test("sign-only wallets that return a raw 64-byte signature are recognized for later verification", async () => {
  const unsigned = await makeUnsignedFixture();
  const raw = new Uint8Array(64).fill(0x22);
  const result = inspectSignedWire(raw, unsigned.bytes);
  assert.equal(result.kind, "raw-64-byte-signature");
  assert.equal(result.messageMatchesUnsigned, false);
});

test("buildSignedWire reattaches a signature to the exact message and rejects invalid inputs", async () => {
  const unsigned = await makeUnsignedFixture();
  const signature = new Uint8Array(64).fill(0x44);
  const wire = buildSignedWire(signature, unsigned.bytes);
  assert.ok(wire);
  assert.equal(wire.length, unsigned.bytes.length);
  assert.deepEqual([...wire.subarray(1, 65)], [...signature]);
  assert.deepEqual([...wire.subarray(65)], [...unsigned.bytes.subarray(65)], "message bytes are unchanged");
  assert.equal(buildSignedWire(new Uint8Array(63), unsigned.bytes), null);
  const tampered = Uint8Array.from(unsigned.bytes);
  tampered[70] ^= 0xff;
  assert.ok(buildSignedWire(signature, tampered));
});

test("base64 transport and display helpers stay safe for JSON DTOs", async () => {
  const unsigned = await makeUnsignedFixture();
  const encoded = Buffer.from(unsigned.bytes).toString("base64");
  assert.deepEqual([...base64ToBytes(encoded)], [...unsigned.bytes]);
  assert.equal(formatAtomsDisplay("2000"), "0.002");
  assert.equal(formatAtomsDisplay("0"), "0");
  assert.equal(formatAtomsDisplay("bad"), "—");
  assert.match(shortenAddress(DIRECT_DSTOCK_MINT), /…/u);
});
