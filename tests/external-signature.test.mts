import assert from "node:assert/strict";
import { createHash, createPrivateKey, createPublicKey, sign } from "node:crypto";
import { test } from "node:test";
import { address, getBase58Decoder, getCompiledTransactionMessageEncoder } from "@solana/kit";
import { verifyExternalSignature } from "../lib/transactions/external-signature.mts";
import { LOOKUP_TABLE_PROGRAM, validateManagedWalletSignature } from "../lib/transactions/wire.mts";

// Offline deterministic keys, fake blockhash, instruction data and table.
const key = createPrivateKey({ key: Buffer.concat([
  Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.alloc(32, 55),
]), type: "pkcs8", format: "der" });
const base58 = getBase58Decoder();
const wallet = address(base58.decode(createPublicKey(key).export({ type: "spki", format: "der" }).subarray(-32)));
const acct = (n: number) => address(base58.decode(Buffer.alloc(32, n)));
const input = acct(1);
const output = acct(2);
const route = acct(3);
const table = acct(4);
const lighthouse = address("L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95");
const economics = {
  loadedAddresses: { writable: [input, output, route], readonly: [] },
  effects: { terms: { input: { ata: input }, output: { ata: output }, taker: wallet } },
};

function fixtureRpc() {
  const reads: string[][] = [];
  const data = Buffer.alloc(56 + 32 * 4);
  data.writeUInt32LE(1);
  data.fill(255, 4, 12);
  for (const i of [1, 2, 3, 4]) data.fill(i, 56 + 32 * (i - 1), 56 + 32 * i);
  const rpc = { getMultipleAccounts(keys: string[]) {
    reads.push(keys);
    return { send: async () => ({ context: { slot: BigInt(9) },
      value: keys.map(() => ({ owner: LOOKUP_TABLE_PROGRAM, executable: false, data: [data.toString("base64"), "base64"] })),
    }) };
  } } as unknown as Parameters<typeof verifyExternalSignature>[0];
  return { rpc, reads };
}

const lookup = { lookupTableAddress: table, writableIndexes: [0, 1, 2], readonlyIndexes: [] as number[] };
const message = {
  version: 0 as const,
  header: { numSignerAccounts: 1, numReadonlySignerAccounts: 0, numReadonlyNonSignerAccounts: 2 },
  staticAccounts: [wallet, acct(5), acct(6)], lifetimeToken: acct(7), addressTableLookups: [lookup],
  instructions: [
    { programAddressIndex: 1, accountIndices: [], data: Uint8Array.of(2, 0, 0, 1, 0) },
    { programAddressIndex: 2, accountIndices: [0, 3, 4, 5], data: Uint8Array.of(10, 20, 30) },
  ],
};
// ABI-derived AssertTokenAccountMulti(Amount >= n, Delegate == None, TokenAccountOwnerIsDerived).
// Mirrors the observed +74-byte shape, without using a live packet or claiming to know its values.
const assertion = (index: number, n: number) => ({ programAddressIndex: 3, accountIndices: [index],
  data: Uint8Array.of(10, 0, 3, 2, n, 0, 0, 0, 0, 0, 0, 0, 4, 3, 0, 0, 8) });
const augmented = {
  ...message, header: { ...message.header, numReadonlyNonSignerAccounts: 3 },
  staticAccounts: [...message.staticAccounts, lighthouse],
  addressTableLookups: [{ ...lookup, writableIndexes: [1, 0, 2] }],
  instructions: [message.instructions[0], { ...message.instructions[1], accountIndices: [0, 5, 4, 6] },
    assertion(5, 0), assertion(4, 20)],
};

function packet(value: typeof message, signed = true) {
  const bytes = Buffer.from(getCompiledTransactionMessageEncoder().encode(value));
  const count = value.header.numSignerAccounts;
  return Buffer.concat([Buffer.of(count), signed ? sign(null, bytes, key) : Buffer.alloc(64), Buffer.alloc(64 * (count - 1)), bytes]);
}
const original = packet(message, false);
const digest = createHash("sha256").update(original.subarray(65)).digest("hex");
function verify(bytes: Buffer, commitment = digest, evidence = economics, rpc = fixtureRpc().rpc) {
  return verifyExternalSignature(rpc, original.toString("base64"), bytes.toString("base64"), wallet, commitment, evidence);
}

test("external wallet preserves signed +74-byte Lighthouse packet and resolved ALT semantics in one RPC read", async () => {
  const { reads, rpc } = fixtureRpc();
  const signed = packet(augmented);
  assert.equal(signed.length - original.length, 74);
  const { signature, wire } = await verify(signed, digest, economics, rpc);
  assert.deepEqual(reads, [[table]]);
  assert.equal(signature, base58.decode(signed.subarray(1, 65)));
  assert.deepEqual(Buffer.from(wire.messageBytes), signed.subarray(65));
  assert.deepEqual(wire.loadedAddresses.writable, [output, input, route]);
  await assert.rejects(validateManagedWalletSignature(original, signed, wallet, digest), /changed-transaction-message/u);
  await verify(packet(message));
  await verify(packet({ ...augmented, addressTableLookups: [{ ...augmented.addressTableLookups[0], lookupTableAddress: acct(8) }] }));
});

test("rejects stale approval, invalid signatures, changed roles, account references, order, data and blockhash", async () => {
  const bad = packet(augmented);
  bad[12] ^= 1;
  await assert.rejects(verify(bad), /invalid-transaction-signature/u);
  await assert.rejects(verify(original));
  await assert.rejects(verify(packet(augmented), "0".repeat(64)));
  await assert.rejects(verify(packet(augmented), digest, { ...economics, loadedAddresses: { writable: [input, route, output], readonly: [] } }));
  const [compute, swap, ...rest] = augmented.instructions;
  for (const changes of [
    { lifetimeToken: acct(8) },
    { staticAccounts: [acct(8), ...augmented.staticAccounts.slice(1)] },
    { header: { ...augmented.header, numSignerAccounts: 2, numReadonlyNonSignerAccounts: 2 } },
    { header: { ...augmented.header, numReadonlyNonSignerAccounts: 2 } },
    { instructions: [swap, compute, ...rest] },
    { instructions: [compute, { ...swap, data: Uint8Array.of(10, 19, 30) }, ...rest] },
    { instructions: [compute, { ...swap, accountIndices: [0, 4, 5, 6] }, ...rest] },
    { addressTableLookups: [{ ...lookup, writableIndexes: [1, 0, 3] }] },
    { addressTableLookups: [{ ...lookup, writableIndexes: [1, 0, 9] }] },
  ]) await assert.rejects(verify(packet({ ...augmented, ...changes })));
});

test("only exact Lighthouse assertions on reviewed targets may follow the swap", async () => {
  const [compute, swap, ix] = augmented.instructions;
  const check = (changes: Partial<typeof ix>) => verify(packet({ ...augmented, instructions: [compute, swap, { ...ix, ...changes }] }));
  await check({ data: Uint8Array.of(5, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 4), accountIndices: [0] });
  for (const changes of [
    { accountIndices: [6] }, { accountIndices: [0] }, { accountIndices: [4, 5] },
    { programAddressIndex: 2 }, { data: ix.data.slice(0, -1) }, { data: Uint8Array.of(...ix.data, 0) },
    ...[[0, 0], [0, 1], [0, 4], [1, 3], [1, 9], [2, 2], [2, 131], [3, 6], [12, 8], [14, 1], [15, 1], [16, 0]]
      .map(([index, value]) => ({ data: ix.data.with(index, value) })),
  ]) await assert.rejects(check(changes));
});
