import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { test } from "node:test";
import { getBase58Decoder } from "@solana/kit";
import { createCompatibilityPacket, verifyCompatibilityPacket } from "../lib/transactions/privy-compatibility.mts";
import { decodeV0Transaction } from "../lib/transactions/wire.mts";
import { createManagedJupiterExecute } from "../lib/transactions/jupiter-adapter.mts";

const time = Date.parse("2026-12-02T00:00:00Z");
const identity = { userId: "did:privy:fixture", sessionId: "isolated-test-session", expiresAt: time / 1000 + 60 };
const key = generateKeyPairSync("ed25519");
const base58 = getBase58Decoder();
const wallet = base58.decode(key.publicKey.export({ type: "spki", format: "der" }).subarray(-32));
const secret = "synthetic-harness-key";

test("the sign-only harness binds two and three signer packets to the original wallet and live session", async () => {
  for (const profile of ["two-empty", "two-presigned", "three-empty", "three-presigned"] as const) {
    const packet = await createCompatibilityPacket(secret, identity, wallet, profile, time);
    const original = decodeV0Transaction(packet.transaction);
    const count = profile.startsWith("two") ? 2 : 3;
    assert.equal(original.signers.length, count);
    assert.equal(original.signers.at(-1), wallet);
    assert.equal(original.slots.at(-1)?.some(Boolean), false);
    assert.equal(original.slots.slice(0, -1).every(slot => slot.some(Boolean) === profile.endsWith("presigned")), true);
    const bytes = Buffer.from(packet.transaction, "base64");
    sign(null, original.messageBytes, key.privateKey).copy(bytes, 1 + 64 * (count - 1));
    const signed = { ...packet, signedTransaction: bytes.toString("base64") };
    await verifyCompatibilityPacket(secret, identity, wallet, signed, time);
    await assert.rejects(verifyCompatibilityPacket(secret, identity, wallet, signed, packet.expiresAt), /compatibility-challenge/);
    await assert.rejects(verifyCompatibilityPacket(secret, { ...identity, sessionId: "different" }, wallet, signed, time), /compatibility-challenge/);
    await assert.rejects(verifyCompatibilityPacket(secret, identity, original.signers[0], signed, time), /compatibility-challenge/);
    await assert.rejects(verifyCompatibilityPacket(secret, identity, wallet, { ...signed, signedTransaction: packet.transaction }, time), /signature/);
    bytes[1] ^= 1;
    await assert.rejects(verifyCompatibilityPacket(secret, identity, wallet, { ...signed, signedTransaction: bytes.toString("base64") }, time), /changed-signature-slot/);
    bytes[1] ^= 1;
    bytes[1 + 64 * (count - 1)] ^= 1;
    await assert.rejects(verifyCompatibilityPacket(secret, identity, wallet, { ...signed, signedTransaction: bytes.toString("base64") }, time), /signature/);
  }
});

test("Jupiter execute sends the exact partially signed packet and retains signatures from ambiguous responses", async () => {
  const signature = base58.decode(new Uint8Array(64).fill(7));
  const input = { requestId: "fixture-execute", signedTransaction: "original-packet", lastValidBlockHeight: "1234",
    inputAtoms: "1000", outputAtoms: "2000" };
  const fetcher = (response: Response, height: string | null): typeof fetch => async (url, options) => {
    assert.equal(url, "https://api.jup.ag/swap/v2/execute");
    assert.equal(options?.method, "POST");
    assert.equal(options?.redirect, "error");
    assert.equal(options?.cache, "no-store");
    assert.equal(new Headers(options?.headers).get("x-api-key"), "fixture-key");
    assert.deepEqual(JSON.parse(String(options?.body)), {
      requestId: input.requestId, signedTransaction: input.signedTransaction, ...(height === null ? {} : { lastValidBlockHeight: height }),
    });
    return response;
  };
  const success = { status: "Success", code: 0, signature, slot: "1200", totalInputAmount: "1000", totalOutputAmount: "2000" };
  const run = (value: unknown, status = 200) =>
    createManagedJupiterExecute("fixture-key", fetcher(Response.json(value, { status }), "1234"))(input);
  assert.deepEqual(await run(success), { kind: "reported-success", signature, slot: "1200", inputAtoms: "1000", outputAtoms: "2000" });
  assert.deepEqual(await run({ ...success, totalOutputAmount: "1999" }), { kind: "ambiguous", reason: "response", signature });
  assert.deepEqual(await run({ signature }, 429), { kind: "ambiguous", reason: "rate-limited", signature });
  assert.deepEqual(await run({ status: "Failed", code: -2002 }, 400), { kind: "ambiguous", reason: "response" });
  assert.deepEqual(await run({ ...success, slot: null }), { kind: "ambiguous", reason: "response", signature });
  assert.deepEqual(await createManagedJupiterExecute("fixture-key", fetcher(new Response("<invalid>"), null))(
    { ...input, lastValidBlockHeight: null }), { kind: "ambiguous", reason: "response" });
  assert.deepEqual(await createManagedJupiterExecute("fixture-key", async () => { throw new Error("network"); })(input),
    { kind: "ambiguous", reason: "transport" });
});
