import assert from "node:assert/strict";
import { createHash, createPrivateKey, createPublicKey, sign } from "node:crypto";
import { test } from "node:test";
import { address, getBase58Decoder, getCompiledTransactionMessageEncoder } from "@solana/kit";
import type { ConnectedStandardSolanaWallet } from "@privy-io/react-auth/solana";
import { signApprovedPrivyTransaction } from "../lib/transactions/privy-signing.mts";
import { compareSigningPackets, type SigningComparison } from "../lib/transactions/signing-comparison.mts";
import { parseSigningDiagnostic } from "../lib/transactions/signing-diagnostics.mts";
import { decodeV0Transaction, attachWalletSignature, inspectV0Transaction, validateManagedWalletSignature, validateWalletSignature, type WireExpectations } from "../lib/transactions/wire.mts";

// Deterministic, public test-only seeds and addresses. No RPC or real wallet is involved.
function fixtureKey(byte: number) {
  const key = createPrivateKey({ key: Buffer.concat([
    Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.alloc(32, byte),
  ]), type: "pkcs8", format: "der" });
  const publicKey = createPublicKey(key).export({ type: "spki", format: "der" }).subarray(-32);
  return { key, address: address(getBase58Decoder().decode(publicKey)) };
}

const payer = fixtureKey(1);
const extraSigner = fixtureKey(2);
const program = fixtureKey(3).address;
const tableAddress = fixtureKey(4).address;
const writable = fixtureKey(5).address;
const readonly = fixtureKey(6).address;
const blockhash = fixtureKey(7).address;
const message = {
  version: 0 as const,
  header: { numSignerAccounts: 2, numReadonlySignerAccounts: 1, numReadonlyNonSignerAccounts: 1 },
  staticAccounts: [payer.address, extraSigner.address, program],
  lifetimeToken: blockhash,
  addressTableLookups: [{ lookupTableAddress: tableAddress, writableIndexes: [1], readonlyIndexes: [0] }],
  instructions: [{ programAddressIndex: 2, accountIndices: [0, 3, 4], data: Uint8Array.of(42) }],
};
const table = {
  owner: "AddressLookupTab1e1111111111111111111111111",
  active: true,
  activeAddressCount: 2,
  addresses: [readonly, writable],
};
const expected: WireExpectations = {
  feePayer: payer.address, signers: [payer.address, extraSigner.address], recentBlockhash: blockhash,
  lookupTables: new Map([[tableAddress, table]]),
};
const encoder = getCompiledTransactionMessageEncoder();
const messageBytes = Buffer.from(encoder.encode(message));
const original = Buffer.concat([Buffer.from([2]), Buffer.alloc(128), messageBytes]);
const encodedTransaction = original.toString("base64");

function withSignature(transaction: Uint8Array, signer: typeof payer, slot = 0) {
  const wire = Buffer.from(transaction);
  sign(null, wire.subarray(129), signer.key).copy(wire, 1 + 64 * slot);
  return wire;
}

test("inspects exact V0 bytes, partial slots, account roles and runtime lookup ordering", async () => {
  const signed = withSignature(original, payer);
  const result = await inspectV0Transaction(signed.toString("base64"), expected);
  assert.deepEqual(Buffer.from(result.messageBytes), messageBytes);
  assert.equal(result.messageCommitment, createHash("sha256").update(messageBytes).digest("hex"));
  assert.equal(result.eligibleForExecution, false);
  assert.equal(result.feePayer, payer.address);
  assert.equal(result.recentBlockhash, blockhash);
  assert.deepEqual(result.occupiedSignatureSlots, [true, false]);
  assert.deepEqual(result.accounts.map(account => [account.address, account.signer, account.writable]), [
    [payer.address, true, true], [extraSigner.address, true, false], [program, false, false],
    [writable, false, true], [readonly, false, false],
  ]);
  assert.equal(result.instructions[0].program, program);
  assert.deepEqual(result.instructions[0].accounts.map(account => account.address), [payer.address, writable, readonly]);
});

test("rejects malformed base64, packet size, wire versions and malformed messages", async () => {
  const legacy = Buffer.concat([original.subarray(0, 129), Buffer.from(encoder.encode({
    ...message, version: "legacy", instructions: [],
  }))]);
  const v1 = Buffer.from(original);
  v1[129] = 0x81;
  for (const encoded of [
    "", encodedTransaction + "\n", encodedTransaction.slice(0, -1),
    "####", "YR==", Buffer.alloc(1233).toString("base64"),
    original.subarray(0, -1).toString("base64"),
    Buffer.concat([original, Buffer.of(0)]).toString("base64"),
  ]) await assert.rejects(inspectV0Transaction(encoded, expected));
  for (const wire of [legacy, v1]) {
    await assert.rejects(inspectV0Transaction(wire.toString("base64"), expected), /unsupported-transaction-version/);
  }
  const wrongSlots = Buffer.concat([Buffer.of(1), original.subarray(65)]);
  await assert.rejects(inspectV0Transaction(wrongSlots.toString("base64"), expected), /invalid-transaction-message/);
});

test("rejects unresolved or invalid ALTs, invalid indexes and mismatched expectations", async () => {
  for (const badTable of [
    { ...table, owner: program }, { ...table, active: false }, { ...table, activeAddressCount: 1 },
    { ...table, addresses: [readonly, "invalid"] }, { ...table, addresses: [readonly, payer.address] },
  ]) await assert.rejects(inspectV0Transaction(encodedTransaction, {
    ...expected, lookupTables: new Map([[tableAddress, badTable]]),
  }));
  await assert.rejects(inspectV0Transaction(encodedTransaction, { ...expected, lookupTables: undefined }), /invalid-lookup-table/);
  for (const instruction of [
    { programAddressIndex: 3, accountIndices: [0] }, { programAddressIndex: 2, accountIndices: [5] },
  ]) {
    const wire = Buffer.concat([original.subarray(0, 129), Buffer.from(encoder.encode({ ...message, instructions: [instruction] }))]);
    await assert.rejects(inspectV0Transaction(wire.toString("base64"), expected), /invalid-instruction-index/);
  }
  await assert.rejects(inspectV0Transaction(encodedTransaction, { ...expected, feePayer: extraSigner.address }), /unexpected-signers/);
  await assert.rejects(inspectV0Transaction(encodedTransaction, { ...expected, signers: [payer.address] }), /unexpected-signers/);
  await assert.rejects(inspectV0Transaction(encodedTransaction, { ...expected, recentBlockhash: program }), /unexpected-blockhash/);
});

test("verifies the selected signature and preserves messages and all other signature slots", async () => {
  const partial = withSignature(original, payer);
  await validateWalletSignature(original, partial, payer.address);
  const presigned = withSignature(original, extraSigner, 1);
  await validateWalletSignature(presigned, withSignature(presigned, payer), payer.address);
  await assert.rejects(validateWalletSignature(original, withSignature(presigned, payer), payer.address), /changed-signature-slot/);
  await assert.rejects(validateWalletSignature(presigned, partial, payer.address), /changed-signature-slot/);
  await assert.rejects(validateWalletSignature(original, partial, program), /unexpected-wallet-signer/);
  const changedMessage = encoder.encode({ ...message, lifetimeToken: program });
  const tampered = Buffer.concat([partial.subarray(0, 129), Buffer.from(changedMessage)]);
  await assert.rejects(validateWalletSignature(original, tampered, payer.address), /changed-transaction-message/);
  const badSignature = withSignature(original, extraSigner);
  await assert.rejects(validateWalletSignature(original, badSignature, payer.address), /invalid-transaction-signature/);
  await assert.rejects(inspectV0Transaction(badSignature.toString("base64"), expected), /invalid-transaction-signature/);
});

test("managed signature validation binds the issued commitment and distinguishes message from slot changes", async () => {
  const commitment = createHash("sha256").update(messageBytes).digest("hex");
  const partial = withSignature(original, payer);
  assert.equal(await validateManagedWalletSignature(original, partial, payer.address, commitment),
    getBase58Decoder().decode(partial.subarray(1, 65)));
  await assert.rejects(validateManagedWalletSignature(original, partial, payer.address, "0".repeat(64)),
    /unapproved-transaction-message/u);
  const presigned = withSignature(original, extraSigner, 1);
  const signed = withSignature(presigned, payer);
  await assert.rejects(validateManagedWalletSignature(original, signed, payer.address, commitment),
    /changed-signature-slot/u);
  const changedMessage = encoder.encode({ ...message, lifetimeToken: program });
  const tampered = Buffer.concat([partial.subarray(0, 129), Buffer.from(changedMessage)]);
  await assert.rejects(validateManagedWalletSignature(original, tampered, payer.address, commitment),
    /changed-transaction-message/u);
});

test("attaches a raw wallet signature to its original sponsored v0 packet without changing other slots", async () => {
  const sponsored = withSignature(original, payer);
  const selectedSigned = withSignature(original, extraSigner, 1);
  const rawSignature = selectedSigned.subarray(1 + 64, 1 + 128);
  const signed = attachWalletSignature(sponsored, rawSignature, extraSigner.address);
  await validateWalletSignature(sponsored, signed, extraSigner.address);
  assert.deepEqual(Buffer.from(signed.subarray(1, 65)), Buffer.from(sponsored.subarray(1, 65)));
  assert.deepEqual(Buffer.from(signed.subarray(129)), Buffer.from(sponsored.subarray(129)));
  assert.deepEqual(Buffer.from(signed.subarray(65, 129)), Buffer.from(rawSignature));
  assert.throws(() => attachWalletSignature(sponsored, rawSignature.subarray(1), extraSigner.address), /invalid-wallet-signature/);
  assert.throws(() => attachWalletSignature(sponsored, rawSignature, program), /unexpected-wallet-signer/);
});

const chain = "solana:devnet" as const;
const feature = "solana:signTransaction" as const;
type StandardWallet = ConnectedStandardSolanaWallet["standardWallet"];
const standardWallet: StandardWallet = {
  version: "1.0.0", name: "Offline fixture", icon: "data:image/svg+xml;base64,AA==",
  chains: [chain],
  accounts: [{ address: payer.address, publicKey: new Uint8Array(32), chains: [chain], features: [feature] }],
  features: { [feature]: { version: "1.0.0", supportedTransactionVersions: [0], signTransaction: async () => [] } },
};

test("Privy adapter signs only an approved message for an explicitly selected, verified V0 wallet", async () => {
  let calls = 0;
  const mockSign = async (input: { transaction: Uint8Array; chain?: string } | undefined,
    ...rest: { transaction: Uint8Array; chain?: string }[]) => {
    calls++;
    assert.ok(input);
    assert.deepEqual(Buffer.from(input.transaction), original);
    assert.equal(input.chain, chain);
    assert.deepEqual(rest, []);
    return { signedTransaction: withSignature(input.transaction, payer) };
  };
  const wallet = { address: payer.address, standardWallet, signTransaction: mockSign };
  const approval = { userId: "user", chain, wallet: payer.address,
    messageCommitment: createHash("sha256").update(messageBytes).digest("hex") };
  const input = { authenticatedUserId: "user", verifiedAssociatedAddresses: [payer.address],
    selectedAddress: payer.address, chain, wallet, encodedTransaction, expected, approval };
  for (const rejected of [
    { ...input, authenticatedUserId: "other" }, { ...input, verifiedAssociatedAddresses: [] },
    { ...input, selectedAddress: null }, { ...input, selectedAddress: extraSigner.address },
    { ...input, chain: "solana:mainnet" as const }, { ...input, approval: null },
    { ...input, approval: { ...approval, messageCommitment: "changed" } },
    { ...input, wallet: { ...wallet, standardWallet: { ...standardWallet, features: {} } } },
  ]) await assert.rejects(signApprovedPrivyTransaction(rejected));
  const legacyOnly = {
    ...standardWallet,
    features: { [feature]: { ...standardWallet.features[feature]!, supportedTransactionVersions: ["legacy" as const] } },
  };
  await assert.rejects(signApprovedPrivyTransaction({ ...input, wallet: { ...wallet, standardWallet: legacyOnly } }),
    /wallet-v0-unsupported/);
  assert.equal(calls, 0);
  let comparisons = 0;
  const result = await signApprovedPrivyTransaction({ ...input, onMismatch: () => { comparisons++; } });
  assert.deepEqual(Buffer.from(result), withSignature(original, payer));
  assert.equal(comparisons, 0);
  assert.equal(calls, 1);
  const badSigner = async () => ({ signedTransaction: withSignature(original, extraSigner) });
  await assert.rejects(signApprovedPrivyTransaction({ ...input, wallet: { ...wallet, signTransaction: badSigner } }),
    /invalid-transaction-signature/);
});

const lighthouse = address("L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95");
const compute = address("ComputeBudget111111111111111111111111111111");
function packet(changes: Partial<typeof message> = {}) {
  return Buffer.concat([original.subarray(0, 129), Buffer.from(encoder.encode({ ...message, ...changes }))]);
}
const decode = (bytes: Buffer) => decodeV0Transaction(bytes.toString("base64"));

test("Privy build signing preserves the entire returned packet for server verification only", async () => {
  const mainnet = "solana:mainnet" as const;
  const build = { ...message, header: { ...message.header, numSignerAccounts: 1, numReadonlySignerAccounts: 0 } };
  const unsigned = Buffer.from(encoder.encode(build));
  const returned = Buffer.from(encoder.encode({ ...build, staticAccounts: [...build.staticAccounts, lighthouse],
    instructions: [...build.instructions, ...[0, 1].map(index => ({
      programAddressIndex: 3, accountIndices: [index], data: new Uint8Array(17),
    }))] }));
  const signed = Buffer.concat([Buffer.of(1), sign(null, returned, payer.key), returned]);
  const input = {
    authenticatedUserId: "user", verifiedAssociatedAddresses: [payer.address], selectedAddress: payer.address, chain: mainnet,
    wallet: { address: payer.address, standardWallet: { ...standardWallet, chains: [mainnet],
      accounts: [{ ...standardWallet.accounts[0], chains: [mainnet] }] }, signTransaction: async () => ({ signedTransaction: signed }) },
    encodedTransaction: Buffer.concat([Buffer.of(1), Buffer.alloc(64), unsigned]).toString("base64"),
    expected: { ...expected, signers: [payer.address] },
    approval: { userId: "user", chain: mainnet, wallet: payer.address,
      messageCommitment: createHash("sha256").update(unsigned).digest("hex") },
  };
  assert.equal(returned.length - unsigned.length, 74);
  await assert.rejects(signApprovedPrivyTransaction(input), /changed-transaction-message/);
  const result = await signApprovedPrivyTransaction({ ...input, executionMode: "build" });
  assert.deepEqual(Buffer.from(result), signed);
  await assert.rejects(signApprovedPrivyTransaction({ ...input, executionMode: "build",
    wallet: { ...input.wallet, signTransaction: async () => ({ signedTransaction: signed.subarray(1, 65) }) } }), /invalid-wallet-response/);
});

test("comparison distinguishes unchanged messages, sponsor slots and returned wallet signatures", async () => {
  const partial = withSignature(original, payer);
  const signed = withSignature(partial, extraSigner, 1);
  const diff = await compareSigningPackets(decode(partial), decode(signed), extraSigner.address, standardWallet);
  assert.equal(diff.messageEqual, true);
  assert.deepEqual(diff.originalOccupied, [true, false]);
  assert.deepEqual(diff.returnedOccupied, [true, true]);
  assert.deepEqual(diff.slotsEqual, [true, false]);
  assert.equal(diff.signatureOnOriginal, "valid");
  assert.equal(diff.signatureOnReturned, "valid");
  assert.equal(diff.instructions[0].change, "unchanged");
});

test("in-memory comparison distinguishes insertions, moves, removals and modified instruction data", async () => {
  const ix = message.instructions[0];
  const before = packet({ staticAccounts: [...message.staticAccounts, compute],
    instructions: [ix, { ...ix, programAddressIndex: 3, accountIndices: [] }] });
  const after = packet({ staticAccounts: [...message.staticAccounts, compute, lighthouse],
    instructions: [{ ...ix, programAddressIndex: 4 }, { ...ix, programAddressIndex: 3, accountIndices: [], data: Uint8Array.of(2, 3) },
      { ...ix, accountIndices: [0, 3, 5] }] });
  const diff = await compareSigningPackets(decode(before), decode(after), payer.address, standardWallet);
  assert.deepEqual(diff.instructions.map(i => [i.program, i.change]), [
    ["lighthouse", "added"], ["compute-budget", "modified"], ["other", "reindexed"],
  ]);
  assert.deepEqual(diff.instructions[1].dataBytes, [1, 2]);
  assert.equal(diff.instructions[1].dataEqual, false);
  assert.equal(diff.instructions[2].accountsEqual, true);
  assert.equal(diff.instructions[2].to, 2);
  assert.equal(diff.staticAccountsEqual, false);
  assert.equal(diff.signatureOnReturned, "missing");
  const reverse = await compareSigningPackets(decode(after), decode(before), payer.address, standardWallet);
  assert.equal(reverse.instructions.find(i => i.program === "lighthouse")?.change, "removed");
  const reversed = packet({ instructions: [{ ...ix, data: Uint8Array.of(7) }, ix] });
  const moved = await compareSigningPackets(decode(original), decode(reversed), payer.address, standardWallet);
  assert.equal(moved.instructions[1].change, "moved");
});

test("account, header, payer, blockhash and lookup changes are visible without resolving tables", async () => {
  const changed = packet({ staticAccounts: [writable, extraSigner.address, program], lifetimeToken: readonly,
    header: { ...message.header, numReadonlySignerAccounts: 0 },
    addressTableLookups: [{ ...message.addressTableLookups[0], lookupTableAddress: readonly, writableIndexes: [2] }] });
  const diff = await compareSigningPackets(decode(original), decode(changed), payer.address, standardWallet);
  assert.equal(diff.payerEqual || diff.blockhashEqual || diff.tablesEqual || diff.writableIndexesEqual, false);
  assert.equal(diff.readonlyIndexesEqual, true);
  assert.equal(diff.returned.readonlySigners, 0);
  assert.equal(diff.instructions[0].accountsEqual, false);
  assert.equal(diff.instructions[0].indicesEqual, true);
});

test("mismatch always rejects even if reporting throws, and only bounded sanitized detail can reach logs", async () => {
  // Synthetic +74 bytes, not a reconstruction of the missing Phantom response.
  const changed = withSignature(packet({ instructions: [...message.instructions,
    { programAddressIndex: 2, accountIndices: [], data: new Uint8Array(71).fill(123) }] }), payer);
  const reported = Promise.withResolvers<SigningComparison>();
  const wallet = { address: payer.address, standardWallet: { ...standardWallet, isWalletConnectSolana: true },
    signTransaction: async () => ({ signedTransaction: changed }) };
  const input = { authenticatedUserId: "user", verifiedAssociatedAddresses: [payer.address],
    selectedAddress: payer.address, chain, wallet, encodedTransaction, expected,
    approval: { userId: "user", chain, wallet: payer.address, messageCommitment: createHash("sha256").update(messageBytes).digest("hex") } };
  await assert.rejects(signApprovedPrivyTransaction({ ...input, onMismatch: diff => {
    reported.resolve(diff);
    throw new Error("report failed");
  } }), /changed-transaction-message/);
  const comparison = await reported.promise;
  assert.equal(comparison.returned.packetBytes - comparison.original.packetBytes, 74);
  assert.equal(comparison.returned.messageBytes - comparison.original.messageBytes, 74);
  assert.equal(comparison.signatureOnOriginal, "invalid");
  assert.equal(comparison.signatureOnReturned, "valid");
  assert.equal(comparison.connector, "wallet-connect");
  assert.equal(comparison.featureVersion, "1.0.0");
  assert.equal(comparison.messageEqual, false);
  const event = { stage: "message-comparison", reason: "modified-message-bytes", comparison,
    traceId: "d1f164e0-0e8a-4a2d-b910-f5826c3691bd" };
  const parsed = parseSigningDiagnostic({ ...event, wallet: payer.address, operationId: event.traceId, action: "signing-diagnostic" });
  assert.deepEqual(parsed, event);
  for (const secret of [payer.address, program, tableAddress, blockhash, "123,123", changed.toString("base64"),
    changed.subarray(1, 65).toString("base64")]) assert.ok(!JSON.stringify(parsed).includes(secret));
  for (const extra of [{ connector: payer.address }, { featureVersion: "secret" }, { raw: "secret" },
    { original: { ...comparison.original, packetBytes: 1233 } }, { slotsEqual: ["secret"] },
    { instructions: [{ ...comparison.instructions[0], data: "secret" }] },
    { instructions: [{ ...comparison.instructions[0], program }] }, { instructions: Array(8).fill(comparison.instructions[0]) }]) {
    assert.equal(parseSigningDiagnostic({ ...event, comparison: { ...comparison, ...extra } }), null);
  }
  const many = packet({ instructions: Array(30).fill(message.instructions[0]) });
  const bounded = await compareSigningPackets(decode(original), decode(many), payer.address, standardWallet);
  assert.equal(bounded.truncated, true);
  assert.ok(Buffer.byteLength(JSON.stringify({ ...event, comparison: bounded, wallet: payer.address,
    operationId: event.traceId, action: "signing-diagnostic" })) <= 3000);
});
