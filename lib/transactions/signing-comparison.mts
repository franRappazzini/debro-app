import { address, getPublicKeyFromAddress, signatureBytes, verifySignature } from "@solana/kit";
import type { ConnectedStandardSolanaWallet } from "@privy-io/react-auth/solana";
import type { decodeV0Transaction } from "./wire.mts";

type Packet = ReturnType<typeof decodeV0Transaction>;
type StandardWallet = ConnectedStandardSolanaWallet["standardWallet"];

// Diagnostic labels only. https://github.com/Jac0xb/lighthouse/blob/main/programs/lighthouse/src/lib.rs
function classify(program: string) {
  if (program === "L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95") return "lighthouse";
  if (program === "ComputeBudget111111111111111111111111111111") return "compute-budget";
  return "other";
}

function equal(a: ArrayLike<unknown>, b: ArrayLike<unknown>) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function describe({ message, messageBytes, slots }: Packet) {
  const tables = message.addressTableLookups ?? [];
  // Compare lookup references, never fetch or emit the resolved addresses.
  const writable = tables.flatMap(t => t.writableIndexes.map(i => `${t.lookupTableAddress}:${i}`));
  const readonly = tables.flatMap(t => t.readonlyIndexes.map(i => `${t.lookupTableAddress}:${i}`));
  const keys = [...message.staticAccounts, ...writable, ...readonly];
  const instructions = message.instructions.map(({ programAddressIndex, accountIndices = [], data = [] }, index) => ({
    index, program: message.staticAccounts[programAddressIndex], programAddressIndex,
    accounts: accountIndices.map(i => keys[i]), accountIndices, data,
  }));
  return {
    counts: {
      packetBytes: 1 + 64 * slots.length + messageBytes.length, messageBytes: messageBytes.length,
      version: message.version, signers: slots.length, readonlySigners: message.header.numReadonlySignerAccounts,
      readonlyNonSigners: message.header.numReadonlyNonSignerAccounts, staticAccounts: message.staticAccounts.length,
      instructions: instructions.length, tables: tables.length, writableLookups: writable.length, readonlyLookups: readonly.length,
    },
    occupied: slots.map(slot => slot.some(Boolean)), tables, instructions,
  };
}

type Instruction = ReturnType<typeof describe>["instructions"][number];

function compareInstructions(before: Instruction[], after: Instruction[]) {
  // Match identical uses first so an insertion doesn't mislabel every subsequent instruction.
  const remaining = new Set(before);
  const pairs = after.map(next => {
    const prior = before.find(ix => remaining.has(ix) && ix.program === next.program &&
      equal(ix.accounts, next.accounts) && equal(ix.data, next.data));
    if (prior) remaining.delete(prior);
    return { prior, next };
  });
  for (const pair of pairs) {
    if (pair.prior) continue;
    pair.prior = before.find(ix => remaining.has(ix) && ix.program === pair.next.program);
    if (pair.prior) remaining.delete(pair.prior);
  }
  function row(prior?: Instruction, next?: Instruction) {
    const dataEqual = !!prior && !!next && equal(prior.data, next.data);
    const accountsEqual = !!prior && !!next && equal(prior.accounts, next.accounts);
    const indicesEqual = !!prior && !!next && prior.programAddressIndex === next.programAddressIndex &&
      equal(prior.accountIndices, next.accountIndices);
    const change = !prior ? "added" : !next ? "removed" : !dataEqual || !accountsEqual ? "modified" :
      !indicesEqual ? "reindexed" : prior.index !== next.index ? "moved" : "unchanged";
    return { program: classify((prior ?? next!).program), change, from: prior?.index ?? null, to: next?.index ?? null,
      dataBytes: [prior?.data.length ?? 0, next?.data.length ?? 0], accounts: [prior?.accounts.length ?? 0, next?.accounts.length ?? 0],
      dataEqual, accountsEqual, indicesEqual };
  }
  const rows = [...pairs.map(({ prior, next }) => row(prior, next)), ...Array.from(remaining, ix => row(ix))];
  // Fit the authenticated route's 3000-byte envelope. Preserve substantive changes ahead of shifts.
  const rank = (change: string) => change === "unchanged" ? 3 : change === "moved" ? 2 : change === "reindexed" ? 1 : 0;
  return { instructions: rows.sort((a, b) => rank(a.change) - rank(b.change)).slice(0, 7), truncated: rows.length > 7 };
}

export async function compareSigningPackets(before: Packet, after: Packet, selected: string, wallet: StandardWallet) {
  const a = describe(before);
  const b = describe(after);
  const slot = after.slots[after.signers.findIndex(key => key === selected)];
  async function check(message: Packet["messageBytes"]) {
    if (!slot?.some(Boolean)) return "missing";
    try {
      const key = await getPublicKeyFromAddress(address(selected));
      return await verifySignature(key, signatureBytes(slot), message) ? "valid" : "invalid";
    } catch { return "unavailable"; }
  }
  const connector = "isWalletConnectSolana" in wallet && wallet.isWalletConnectSolana === true ? "wallet-connect" :
    "isPrivyWallet" in wallet && wallet.isPrivyWallet === true ? "privy" : "wallet-standard";
  const version = wallet.features["solana:signTransaction"]?.version;
  return {
    original: a.counts, returned: b.counts, connector, featureVersion: version === "1.0.0" ? version : "unknown",
    originalOccupied: a.occupied, returnedOccupied: b.occupied,
    slotsEqual: Array.from({ length: Math.max(a.occupied.length, b.occupied.length) }, (_, i) =>
      !!before.slots[i] && !!after.slots[i] && equal(before.slots[i], after.slots[i])),
    messageEqual: equal(before.messageBytes, after.messageBytes),
    signersEqual: equal(before.signers, after.signers), payerEqual: before.signers[0] === after.signers[0],
    blockhashEqual: before.message.lifetimeToken === after.message.lifetimeToken,
    staticAccountsEqual: equal(before.message.staticAccounts, after.message.staticAccounts),
    tablesEqual: equal(a.tables.map(t => t.lookupTableAddress), b.tables.map(t => t.lookupTableAddress)),
    writableIndexesEqual: a.tables.length === b.tables.length && a.tables.every((t, i) => equal(t.writableIndexes, b.tables[i].writableIndexes)),
    readonlyIndexesEqual: a.tables.length === b.tables.length && a.tables.every((t, i) => equal(t.readonlyIndexes, b.tables[i].readonlyIndexes)),
    signatureOnOriginal: await check(before.messageBytes), signatureOnReturned: await check(after.messageBytes),
    ...compareInstructions(a.instructions, b.instructions),
  };
}

export type SigningComparison = Awaited<ReturnType<typeof compareSigningPackets>>;
