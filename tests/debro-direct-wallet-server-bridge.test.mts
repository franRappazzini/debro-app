/**
 * Bridge test: the exact bytes the browser submits must satisfy the server's
 * independent verifier. No RPC, wallet or database is involved.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { generateKeyPair, signBytes } from "@solana/kit";
import { base58Encode } from "../lib/debro-direct/address.mts";
import { classifySignResult } from "../lib/debro-direct/wallet/contract.mts";
import { verifiedTradeSignature } from "../lib/debro-direct/trading-wire.mts";
import { makeUnsignedFixture } from "./fixtures/debro-direct.mts";

/** The panel serializes signed bytes with btoa(String.fromCharCode(...bytes)). */
function panelBase64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

async function signerFixture() {
  const { privateKey, publicKey } = await generateKeyPair();
  const publicBytes = new Uint8Array(await crypto.subtle.exportKey("raw", publicKey));
  const signer = base58Encode(publicBytes);
  const unsigned = await makeUnsignedFixture(signer);
  return { privateKey, signer, unsigned, unsignedBase64: Buffer.from(unsigned.bytes).toString("base64") };
}

test("a verified full signed wire passes the server verifier byte-for-byte", async () => {
  const { privateKey, signer, unsigned, unsignedBase64 } = await signerFixture();
  const signature = await signBytes(privateKey, unsigned.bytes.subarray(65));
  const wire = Uint8Array.from(unsigned.bytes);
  wire.set(signature, 1);

  const client = await classifySignResult(wire, unsigned.bytes, signer);
  assert.equal(client.status, "verified", client.message);
  assert.ok(client.signed);
  assert.deepEqual([...client.signed], [...wire], "the client returns the exact wire, not a recompile");

  assert.equal(
    verifiedTradeSignature(panelBase64(client.signed), unsignedBase64, signer),
    base58Encode(signature),
    "server verifies the exact base64 the panel submits",
  );
});

test("a verified raw 64-byte signature is rebuilt into a wire the server accepts", async () => {
  const { privateKey, signer, unsigned, unsignedBase64 } = await signerFixture();
  const signature = await signBytes(privateKey, unsigned.bytes.subarray(65));

  const client = await classifySignResult(signature, unsigned.bytes, signer);
  assert.equal(client.status, "verified", client.message);
  assert.ok(client.signed);
  assert.deepEqual([...client.signed.subarray(1, 65)], [...signature]);
  assert.deepEqual([...client.signed.subarray(65)], [...unsigned.bytes.subarray(65)], "message bytes unchanged");

  assert.equal(
    verifiedTradeSignature(panelBase64(client.signed), unsignedBase64, signer),
    base58Encode(signature),
  );
});

test("wrong-signer and tampered responses are rejected by both boundaries", async () => {
  const { privateKey, signer, unsigned, unsignedBase64 } = await signerFixture();
  const other = await generateKeyPair();
  const otherPublic = new Uint8Array(await crypto.subtle.exportKey("raw", other.publicKey));
  const otherSigner = base58Encode(otherPublic);
  const message = unsigned.bytes.subarray(65);

  // Structurally valid wire signed by a different key.
  const wrongSignature = await signBytes(other.privateKey, message);
  const wrongWire = Uint8Array.from(unsigned.bytes);
  wrongWire.set(wrongSignature, 1);
  const wrongClient = await classifySignResult(wrongWire, unsigned.bytes, signer);
  assert.equal(wrongClient.status, "invalid-signature");
  assert.equal(wrongClient.signed, undefined);
  assert.equal(verifiedTradeSignature(panelBase64(wrongWire), unsignedBase64, signer), null,
    "server rejects a wire signed by the wrong key");

  // Valid signature by the expected key, but over modified message bytes.
  const tampered = Uint8Array.from(unsigned.bytes);
  tampered[tampered.length - 1] ^= 0xff;
  const tamperedSignature = await signBytes(privateKey, tampered.subarray(65));
  const tamperedWire = Uint8Array.from(tampered);
  tamperedWire.set(tamperedSignature, 1);
  const tamperedClient = await classifySignResult(tamperedWire, unsigned.bytes, signer);
  assert.notEqual(tamperedClient.status, "verified");
  assert.equal(tamperedClient.signed, undefined);
  assert.equal(verifiedTradeSignature(panelBase64(tamperedWire), unsignedBase64, signer), null,
    "server rejects a wire whose message was modified");

  // Arbitrary 64 bytes cannot be promoted to a usable wire.
  const rawClient = await classifySignResult(new Uint8Array(64).fill(0x5a), unsigned.bytes, otherSigner);
  assert.equal(rawClient.status, "invalid-signature");
  assert.equal(rawClient.signed, undefined);
});
