import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { test } from "node:test";
import { address, getBase58Decoder, getTransactionDecoder, getTransactionEncoder, signatureBytes } from "@solana/kit";
import { createCompatibilityPacket, verifyCompatibilityPacket } from "../lib/transactions/privy-compatibility.mts";
import { decodeV0Transaction, validateWalletSignature } from "../lib/transactions/wire.mts";
import { createManagedJupiterExecute } from "../lib/transactions/jupiter-adapter.mts";
import { signApprovedPrivyTransaction } from "../lib/transactions/privy-signing.mts";

import { compatibilityProgram, HarnessFailure, runSigningHarness, type HarnessResult } from "../lib/transactions/privy-harness.mts";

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
    assert.deepEqual(original.message.staticAccounts.slice(count), [compatibilityProgram]);
    assert.equal(original.message.instructions.length, 1);
    assert.equal(original.message.instructions[0].programAddressIndex, count);
    assert.deepEqual(original.message.instructions[0].accountIndices, [count - 1]);
    assert.equal(original.message.instructions[0].data?.length ?? 0, 0);
    assert.equal(original.message.addressTableLookups?.length ?? 0, 0);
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
  assert.deepEqual(await run({ status: "Failed", code: -2002 }, 400), { kind: "rejected", code: -2002, message: "Jupiter could not execute this order (code -2002)." });
  assert.deepEqual(await run({ ...success, slot: null }), { kind: "ambiguous", reason: "response", signature });
  assert.deepEqual(await createManagedJupiterExecute("fixture-key", fetcher(new Response("<invalid>"), null))(
    { ...input, lastValidBlockHeight: null }), { kind: "ambiguous", reason: "response" });
  assert.deepEqual(await createManagedJupiterExecute("fixture-key", async () => { throw new Error("network"); })(input),
    { kind: "ambiguous", reason: "transport" });
});

const chain = "solana:mainnet";
const feature = "solana:signTransaction";
const standardWallet: Parameters<typeof runSigningHarness>[0]["wallet"]["standardWallet"] = {
  version: "1.0.0" as const, name: "Offline fixture", icon: "data:image/svg+xml;base64,AA==" as const,
  chains: [chain], accounts: [{ address: wallet, publicKey: new Uint8Array(32), chains: [chain], features: [feature] }],
  features: { [feature]: { version: "1.0.0", supportedTransactionVersions: [0], signTransaction: async () => [] } },
};

// Match the installed SDK's legacy embedded-wallet Kit decode/sign/encode path with an offline fixture key.
async function signFixture({ transaction }: { transaction: Uint8Array }) {
  const parsed = getTransactionDecoder().decode(transaction);
  const signature = signatureBytes(new Uint8Array(sign(null, Uint8Array.from(parsed.messageBytes), key.privateKey)));
  return { signedTransaction: new Uint8Array(getTransactionEncoder().encode({
    ...parsed, signatures: { ...parsed.signatures, [address(wallet)]: signature },
  })) };
}

test("harness reports verified only after all four exact-wire profiles pass local and server checks", async () => {
  for (const profile of ["two-empty", "two-presigned", "three-empty", "three-presigned"] as const) {
    const packet = await createCompatibilityPacket(secret, identity, wallet, profile, time);
    const results: HarnessResult[] = [];
    await runSigningHarness({ userId: identity.userId, profile, now: () => time,
      wallet: { address: wallet, standardWallet, signTransaction: signFixture }, report: result => results.push(result),
      request: async body => {
        if ("action" in body && body.action === "prepare") return packet;
        await verifyCompatibilityPacket(secret, identity, wallet, body as Parameters<typeof verifyCompatibilityPacket>[3], time);
        return { verified: true };
      },
    });
    assert.deepEqual(results, [
      ...(["preparing", "validating", "requesting", "signature", "verifying"] as const).map(stage => ({ kind: "working", stage })),
      { kind: "verified" },
    ]);
  }
});

test("harness reports sanitized failures at the stage that stopped the diagnostic", async () => {
  const profile = "two-empty";
  const packet = await createCompatibilityPacket(secret, identity, wallet, profile, time);
  const altered = Buffer.from(packet.transaction, "base64");
  altered[1] = 1;
  const errors = new Error("fixture raw error with sensitive contents");
  const cases = [
    { prepareError: errors, stage: "preparing" },
    { prepareError: new HarnessFailure("session"), stage: "preparing", reason: "session" },
    { packet: { expiresAt: time + 100 }, stage: "validating" },
    { packet: { ...packet, expiresAt: time }, stage: "validating", reason: "expired" },
    { packet: { ...packet, transaction: altered.toString("base64") }, stage: "validating" },
    { packet: { ...packet, messageCommitment: "0".repeat(64) }, stage: "validating" },
    { sdkError: errors, stage: "requesting" },
    { sdkError: new Error("User exited the modal before submitting the transaction"), stage: "requesting", reason: "cancelled" },
    { sdkError: new HarnessFailure("refresh"), stage: "requesting", reason: "refresh" },
    { signed: {}, stage: "signature" },
    { signed: { signedTransaction: new Uint8Array(64) }, stage: "signature" },
    { verify: { verified: false }, stage: "verifying" },
    { verify: null, stage: "verifying" },
  ];
  for (const example of cases) {
    const results: HarnessResult[] = [];
    let signCalls = 0, verifyCalls = 0;
    await runSigningHarness({ userId: identity.userId, profile, now: () => time, report: result => results.push(result),
      wallet: { address: wallet, standardWallet, signTransaction: async input => {
        signCalls++;
        if (example.sdkError) throw example.sdkError;
        return example.signed as Awaited<ReturnType<typeof signFixture>> ?? signFixture(input);
      } },
      request: async body => {
        if ("action" in body && body.action === "prepare") {
          if (example.prepareError) throw example.prepareError;
          return example.packet ?? packet;
        }
        verifyCalls++;
        return example.verify;
      },
    });
    assert.deepEqual(results.at(-1), { kind: "failed", stage: example.stage, ...(example.reason ? { reason: example.reason } : {}) });
    assert.equal(signCalls, ["preparing", "validating"].includes(example.stage) ? 0 : 1);
    assert.equal(verifyCalls, example.stage === "verifying" ? 1 : 0);
  }
});

test("Privy raw-signature responses preserve a sponsor signature and verify against the exact approved message", async () => {
  const packet = await createCompatibilityPacket(secret, identity, wallet, "two-presigned", time);
  const original = Buffer.from(packet.transaction, "base64");
  const decoded = decodeV0Transaction(packet.transaction);
  let observed: unknown;
  const result = await signApprovedPrivyTransaction({
    authenticatedUserId: identity.userId, verifiedAssociatedAddresses: [wallet], selectedAddress: wallet,
    wallet: { address: wallet, standardWallet,
      async signTransaction({ transaction }) {
        const message = decodeV0Transaction(Buffer.from(transaction).toString("base64")).messageBytes;
        return { signedTransaction: new Uint8Array(sign(null, message, key.privateKey)) };
      } },
    chain, encodedTransaction: packet.transaction,
    expected: { feePayer: decoded.signers[0], signers: decoded.signers, recentBlockhash: decoded.message.lifetimeToken },
    approval: { userId: identity.userId, wallet, chain, messageCommitment: packet.messageCommitment },
    onStage: (stage, detail) => { if (stage === "signature") observed = detail; },
  });
  assert.deepEqual(observed, { responseKind: "signature", byteLength: 64 });
  await validateWalletSignature(original, result, wallet);
  assert.deepEqual(Buffer.from(result.subarray(1, 65)), Buffer.from(original.subarray(1, 65)));
  assert.deepEqual(Buffer.from(result.subarray(65, 129)), Buffer.from(sign(null, decoded.messageBytes, key.privateKey)));
  await verifyCompatibilityPacket(secret, identity, wallet, { ...packet, signedTransaction: Buffer.from(result).toString("base64") }, time);
});
