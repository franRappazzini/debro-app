import { isDeepStrictEqual } from "node:util";
import { getBase58Decoder, type createSolanaRpc } from "@solana/kit";
import { instructionChange, type ExternalCheck } from "./external-diagnostics.mts";
import { checkLoadedAddresses, requireEvidence } from "./jupiter-simulation.mts";
import { readReferencedLookupTables } from "./lookup-tables.mts";
import { decodeV0Transaction, resolveV0Transaction, type ResolvedTransaction } from "./wire.mts";

type Rpc = Pick<ReturnType<typeof createSolanaRpc>, "getMultipleAccounts">;
const lighthouse = "L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95";

// Immutable Mainnet deployment (slot 294179293). OtterSec verifies the repository
// but omits the commit. The program source is unchanged since this v2.0.0 tag.
// https://github.com/Jac0xb/lighthouse/tree/90ac9750d362a2eabb983a6b238c5bf287640d18/programs/lighthouse/src
// instruction.rs + lib.rs dispatch these single-target assertions to read-only evaluators.
// Borsh 0.10 serializes enum ordinals. Log modes 3/6 invoke SPL Noop (assertion_result.rs).
// Leave field/value decoding and evaluation to the program in mandatory signed simulation.
function checkAssertion(ix: ResolvedTransaction["instructions"][number]) {
  requireEvidence(ix.program === lighthouse, "unsupported-additional-instruction");
  const data = ix.data;
  requireEvidence(data && data.length >= 3 && ix.accounts.length === 1, "unsupported-lighthouse-structure");
  const [kind, log] = data;
  // AccountData, AccountInfo, MintAccount and TokenAccount (single and multi).
  // Excludes memory operations, Merkle CPI, and all other/unknown capabilities.
  requireEvidence([2, 3, 5, 6, 7, 8, 9, 10].includes(kind) && [0, 1, 2, 4, 5].includes(log),
    "unsupported-lighthouse-capability");
  if ([3, 6, 8, 10].includes(kind)) {
    // A nonempty vector needs a count and at least one assertion.
    requireEvidence(data[2] !== 0 && data.length >= 4, "unsupported-lighthouse-structure");
  }
}

// Only for a validated signed packet (including the exact packet recovered at finality).
export function readonlyAssertionTargets(wire: ResolvedTransaction, count: number) {
  const targets = new Set<string>();
  for (const ix of wire.instructions.slice(count)) {
    const target = ix.accounts[0];
    if (ix.program === lighthouse && target && !target.writable && !target.signer) targets.add(target.address);
  }
  for (const ix of wire.instructions.slice(0, count)) {
    targets.delete(ix.program);
    for (const account of ix.accounts) targets.delete(account.address);
  }
  return targets;
}

export async function verifyExternalSignature(rpc: Rpc, original: string, signed: string, wallet: string,
  messageCommitment: string, economics: Record<string, unknown>, check?: ExternalCheck) {
  const before = decodeV0Transaction(original);
  const after = decodeV0Transaction(signed);
  requireEvidence(before.signers.length === 1 && before.signers[0] === wallet && !before.slots[0].some(Boolean) &&
    after.signers.length === 1 && after.signers[0] === wallet && after.slots[0].some(Boolean) &&
    after.message.lifetimeToken === before.message.lifetimeToken, "invalid-external-signing-envelope");

  const { tables } = await readReferencedLookupTables(rpc, before, AbortSignal.timeout(8_000), after);
  // resolveV0Transaction checks the occupied signature against the actual returned message.
  const [approved, wire] = await Promise.all([resolveV0Transaction(before, tables), resolveV0Transaction(after, tables)]);
  requireEvidence(approved.messageCommitment === messageCommitment, "unapproved-transaction-message");
  checkLoadedAddresses(economics.loadedAddresses, approved);

  // Recompilation may reorder keys and ALT indexes, never the resolved economic instructions.
  const count = approved.instructions.length;
  const additions = wire.instructions.slice(count);
  const remaining = new Map(wire.accounts.map(account => [account.address, account]));
  for (const account of approved.accounts) {
    const actual = remaining.get(account.address);
    requireEvidence(actual, "changed-account-set");
    requireEvidence(isDeepStrictEqual(actual, account), "changed-account-permissions");
    remaining.delete(account.address);
  }
  const changed = approved.instructions.findIndex((ix, index) => !isDeepStrictEqual(ix, wire.instructions[index]));
  if (changed !== -1 && check) {
    check.instructionIndex = changed;
    check.change = instructionChange(approved, wire, changed);
  }
  requireEvidence(changed === -1, "changed-original-instructions");
  for (const ix of additions) checkAssertion(ix);
  if (additions.length) {
    const program = remaining.get(lighthouse);
    requireEvidence(program && !program.signer && !program.writable, "unexpected-lighthouse-program");
    remaining.delete(lighthouse);
  }
  const targets = readonlyAssertionTargets(wire, count);
  for (const account of remaining.values()) {
    requireEvidence(!account.writable && !account.signer, "changed-account-permissions");
    requireEvidence(targets.has(account.address), "changed-account-set");
  }
  return { wire, signature: getBase58Decoder().decode(after.slots[0]), lookupTables: [...tables] };
}
