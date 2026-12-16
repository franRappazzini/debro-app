import {
  address, getBase58Decoder, getBase58Encoder, getCompiledTransactionMessageDecoder, getCompiledTransactionMessageEncoder,
  getPublicKeyFromAddress, signatureBytes, verifySignature,
} from "@solana/kit";

const MAX_PACKET_BYTES = 1232;
const SIGNATURE_BYTES = 64;
export const LOOKUP_TABLE_PROGRAM = "AddressLookupTab1e1111111111111111111111111";

export interface LookupTableSnapshot {
  readonly owner: string;
  readonly addresses: readonly string[];
  /** Number of entries usable at the independently verified snapshot slot. */
  readonly activeAddressCount: number;
  readonly active: boolean;
}

export interface WireExpectations {
  readonly feePayer: string;
  readonly signers: readonly string[];
  readonly recentBlockhash: string;
  readonly lookupTables?: ReadonlyMap<string, LookupTableSnapshot>;
}

function equal(a: ArrayLike<number>, b: ArrayLike<number>): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function decodeTransactionBase64(encoded: string): Uint8Array {
  if (typeof encoded !== "string" || !encoded.length || encoded.length > 1644 || encoded.length % 4 !== 0) {
    throw new Error("invalid-transaction-encoding");
  }
  const binary = atob(encoded);
  if (binary.length > MAX_PACKET_BYTES || btoa(binary) !== encoded) throw new Error("invalid-transaction-encoding");
  return Uint8Array.from(binary, character => character.charCodeAt(0));
}

function parseV0(bytes: Uint8Array) {
  if (!bytes.length || bytes.length > MAX_PACKET_BYTES) throw new Error("invalid-transaction-size");
  // A valid packet can only hold a one-byte compact signature count.
  const count = bytes[0];
  const messageOffset = 1 + count * SIGNATURE_BYTES;
  if (!count || messageOffset >= bytes.length) throw new Error("invalid-signature-slots");
  const messageBytes = Uint8Array.from(bytes.subarray(messageOffset));
  if (messageBytes[0] !== 0x80) throw new Error("unsupported-transaction-version");
  const message = getCompiledTransactionMessageDecoder().decode(messageBytes);
  const { numSignerAccounts, numReadonlySignerAccounts, numReadonlyNonSignerAccounts } = message.header;
  if (message.version !== 0 || !equal(messageBytes, getCompiledTransactionMessageEncoder().encode(message)) ||
      count !== numSignerAccounts || numReadonlySignerAccounts >= count ||
      count + numReadonlyNonSignerAccounts > message.staticAccounts.length) {
    throw new Error("invalid-transaction-message");
  }
  const slots = Array.from({ length: count }, (_, index) => {
    const offset = 1 + index * SIGNATURE_BYTES;
    return Uint8Array.from(bytes.subarray(offset, offset + SIGNATURE_BYTES));
  });
  return { messageBytes, message, slots, signers: message.staticAccounts.slice(0, count) };
}

export function decodeV0Transaction(encoded: string) {
  return parseV0(decodeTransactionBase64(encoded));
}

export async function verifySlot(signer: string, bytes: Uint8Array, message: Uint8Array) {
  if (!await verifySignature(await getPublicKeyFromAddress(address(signer)), signatureBytes(bytes), message)) {
    throw new Error("invalid-transaction-signature");
  }
}

/** Verify occupied slots without resolving instruction accounts or lookup tables. */
export async function verifyV0Signatures({ signers, slots, messageBytes }: ReturnType<typeof decodeV0Transaction>) {
  for (const [index, slot] of slots.entries()) {
    if (slot.some(Boolean)) await verifySlot(signers[index], slot, messageBytes);
  }
}

/**
 * Verify base58 signature slots claimed for dispatch against the exact wire
 * message and its signer order. An empty slot stays empty; a claimed slot must
 * be a valid signature by the corresponding message signer.
 */
export async function verifyClaimedSignatures(transaction: string, slots: readonly (string | null)[]) {
  const parsed = decodeV0Transaction(transaction);
  if (slots.length !== parsed.slots.length) throw new Error("invalid-signature-slots");
  const encoder = getBase58Encoder();
  const claimed = parsed.slots.map((slot, index) => {
    const value = slots[index];
    if (value === null) return new Uint8Array(slot.length);
    const bytes = Uint8Array.from(encoder.encode(value));
    if (bytes.length !== slot.length) throw new Error("invalid-transaction-signature");
    return bytes;
  });
  await verifyV0Signatures({ ...parsed, slots: claimed });
}

/** Resolve v0 accounts without changing the original wire message or signatures. */
export async function resolveV0Transaction(
  parsed: ReturnType<typeof decodeV0Transaction>,
  lookupTables?: ReadonlyMap<string, LookupTableSnapshot>,
) {
  const { message, messageBytes, signers, slots } = parsed;
  if (message.lifetimeToken === "11111111111111111111111111111111") throw new Error("unexpected-blockhash");

  const writableLoaded: string[] = [];
  const readonlyLoaded: string[] = [];
  const seenTables = new Set<string>();
  for (const lookup of message.addressTableLookups ?? []) {
    const table = lookupTables?.get(lookup.lookupTableAddress);
    if (!table || table.owner !== LOOKUP_TABLE_PROGRAM || !table.active || seenTables.has(lookup.lookupTableAddress) ||
        !Number.isInteger(table.activeAddressCount) || table.activeAddressCount < 0 ||
        table.activeAddressCount > table.addresses.length || table.addresses.length > 256 ||
        !lookup.writableIndexes.length && !lookup.readonlyIndexes.length) throw new Error("invalid-lookup-table");
    seenTables.add(lookup.lookupTableAddress);
    const resolve = (index: number) => {
      if (index >= table.activeAddressCount) throw new Error("unresolved-lookup-index");
      return address(table.addresses[index]);
    };
    writableLoaded.push(...lookup.writableIndexes.map(resolve));
    readonlyLoaded.push(...lookup.readonlyIndexes.map(resolve));
  }

  const keys = [...message.staticAccounts, ...writableLoaded, ...readonlyLoaded];
  if (keys.length > 256 || new Set(keys).size !== keys.length) throw new Error("invalid-transaction-accounts");
  const { numReadonlySignerAccounts, numReadonlyNonSignerAccounts } = message.header;
  const accounts = keys.map((key, index) => ({
    address: key,
    signer: index < signers.length,
    writable: index < signers.length
      ? index < signers.length - numReadonlySignerAccounts
      : index < message.staticAccounts.length - numReadonlyNonSignerAccounts ||
        index >= message.staticAccounts.length && index < message.staticAccounts.length + writableLoaded.length,
  }));
  const instructions = message.instructions.map(instruction => {
    const { programAddressIndex, accountIndices = [], data } = instruction;
    if (programAddressIndex === 0 || programAddressIndex >= message.staticAccounts.length ||
        accountIndices.some(index => index >= accounts.length)) throw new Error("invalid-instruction-index");
    return { program: keys[programAddressIndex], accounts: accountIndices.map(index => accounts[index]), data };
  });

  await verifyV0Signatures(parsed);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", messageBytes));
  const messageCommitment = Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
  return { version: Number(message.version), messageBytes, messageCommitment, accounts, instructions, signers,
    feePayer: signers[0], recentBlockhash: message.lifetimeToken,
    occupiedSignatureSlots: slots.map(slot => slot.some(Boolean)),
    lookupTableAddresses: [...seenTables], loadedAddresses: { writable: writableLoaded, readonly: readonlyLoaded },
    eligibleForExecution: false as const };
}

export type ResolvedTransaction = Awaited<ReturnType<typeof resolveV0Transaction>>;

export function validateWireExpectations(wire: ResolvedTransaction, expected: WireExpectations) {
  if (wire.feePayer !== expected.feePayer || wire.signers.length !== expected.signers.length ||
      wire.signers.some((signer, index) => signer !== expected.signers[index])) throw new Error("unexpected-signers");
  if (wire.recentBlockhash !== expected.recentBlockhash) throw new Error("unexpected-blockhash");
}

// Offline execution callers retain their original explicit signer and lifetime policy.
export async function inspectV0Transaction(encoded: string, expected: WireExpectations) {
  const wire = await resolveV0Transaction(decodeV0Transaction(encoded), expected.lookupTables);
  validateWireExpectations(wire, expected);
  return wire;
}

/**
 * Validate the wallet's signature on a transaction returned by Privy.
 * Only the wallet's own signature slot may change (from empty to filled).
 * All other signature slots must remain exactly as they were.
 * Message bytes must be unchanged.
 * This strict version is retained for compatibility with existing tests and non-managed flows.
 */
export async function validateWalletSignature(original: Uint8Array, signed: Uint8Array, wallet: string) {
  const before = parseV0(original);
  const after = parseV0(signed);
  if (!equal(before.messageBytes, after.messageBytes)) throw new Error("changed-transaction-message");
  const walletIndex = before.signers.findIndex(signer => signer === wallet);
  if (walletIndex < 0 || before.signers.lastIndexOf(address(wallet)) !== walletIndex) throw new Error("unexpected-wallet-signer");
  for (const [index, slot] of after.slots.entries()) {
    const beforeSlot = before.slots[index];
    const afterHasSig = slot.some(Boolean);
    if (index === walletIndex) {
      // Wallet's slot: must now have a valid signature
      if (!afterHasSig) throw new Error("missing-wallet-signature");
      await verifySlot(after.signers[index], slot, after.messageBytes);
    } else {
      // Non-wallet slots: must not change at all (whether empty or filled)
      if (!equal(beforeSlot, slot)) throw new Error("changed-signature-slot");
      if (afterHasSig) await verifySlot(after.signers[index], slot, after.messageBytes);
    }
  }
  return after.slots.map(slot => slot.some(Boolean) ? getBase58Decoder().decode(slot) : null);
}

/**
 * Validate a wallet's signature on a managed Jupiter transaction against the
 * exact order that was issued.
 *
 * The wallet signature covers the serialized message bytes, so a message that
 * is merely "logically equivalent" under a different serialization is not a
 * valid signature over the issued order. Only signature slots may differ: the
 * wallet's own slot may be filled, every other slot must be unchanged.
 *
 * Errors are intentionally distinct so callers can report whether the wallet
 * changed the message or only a signature slot:
 * - unapproved-transaction-message: the stored order commitment does not match
 * - changed-transaction-message: the returned message differs from the order
 * - changed-signature-slot: a slot other than the wallet's changed
 */
export async function validateManagedWalletSignature(
  original: Uint8Array,
  signed: Uint8Array,
  wallet: string,
  expectedMessageCommitment: string
): Promise<string> {
  const before = parseV0(original);
  const issuedHash = new Uint8Array(await crypto.subtle.digest("SHA-256", before.messageBytes));
  const issuedCommitment = Array.from(issuedHash, byte => byte.toString(16).padStart(2, "0")).join("");
  if (issuedCommitment !== expectedMessageCommitment) {
    throw new Error("unapproved-transaction-message");
  }

  const after = parseV0(signed);
  if (!equal(before.messageBytes, after.messageBytes)) {
    throw new Error("changed-transaction-message");
  }

  const walletIndex = before.signers.findIndex(signer => signer === wallet);
  if (walletIndex < 0 || before.signers.lastIndexOf(address(wallet)) !== walletIndex) {
    throw new Error("unexpected-wallet-signer");
  }
  for (const [index, slot] of after.slots.entries()) {
    if (index !== walletIndex && !equal(before.slots[index], slot)) {
      throw new Error("changed-signature-slot");
    }
  }
  const walletSlot = after.slots[walletIndex];
  if (!walletSlot.some(Boolean)) throw new Error("missing-wallet-signature");
  await verifySlot(after.signers[walletIndex], walletSlot, after.messageBytes);
  return getBase58Decoder().decode(walletSlot);
}

export function attachWalletSignature(original: Uint8Array, signature: Uint8Array, wallet: string) {
  if (signature.byteLength !== SIGNATURE_BYTES) throw new Error("invalid-wallet-signature");
  const parsed = parseV0(original);
  const walletIndex = parsed.signers.findIndex(signer => signer === wallet);
  if (walletIndex < 0 || parsed.signers.lastIndexOf(address(wallet)) !== walletIndex) {
    throw new Error("unexpected-wallet-signer");
  }
  const signed = Uint8Array.from(original);
  signed.set(signature, 1 + walletIndex * SIGNATURE_BYTES);
  return signed;
}
