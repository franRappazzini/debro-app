import { isDeepStrictEqual } from "node:util";
import { getBase58Decoder, type createSolanaRpc } from "@solana/kit";
import type { ManagedEffects } from "./jupiter-managed-swap.mts";
import { checkLoadedAddresses, requireEvidence } from "./jupiter-simulation.mts";
import { readReferencedLookupTables } from "./lookup-tables.mts";
import { decodeV0Transaction, resolveV0Transaction, type ResolvedTransaction } from "./wire.mts";

type Rpc = Pick<ReturnType<typeof createSolanaRpc>, "getMultipleAccounts">;
const lighthouse = "L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95";

// https://github.com/Jac0xb/lighthouse/tree/9590da87a77f0f32091b6e5bf10d257d2f1d236f/programs/lighthouse/src
// instruction.rs, types/assert/{token_account,account_info,operator,log_level,assertion_result}.rs.
// Only balance protections on the reviewed accounts. No memory instructions or CPI logging.
// The exact signed simulation enforces the wallet's additional bounds against post-swap state.
function checkAssertion(ix: ResolvedTransaction["instructions"][number], terms: ManagedEffects["terms"]) {
  const data = Buffer.from(ix.data ?? []);
  const target = ix.accounts[0];
  const token = data[0] === 9 || data[0] === 10; // AssertTokenAccount / Multi
  const native = data[0] === 5; // AssertAccountInfo
  requireEvidence(ix.program === lighthouse && ix.accounts.length === 1 && target.writable &&
    (token && !target.signer && [terms.input.ata, terms.output.ata].includes(target.address) ||
      native && target.signer && target.address === terms.taker) &&
    [0, 1, 2, 4, 5].includes(data[1]), "unsupported-lighthouse-assertion");

  let cursor = 2;
  // Multi uses unsigned LEB128. Our supported subset fits in one canonical byte.
  const count = data[0] === 10 ? data[cursor++] : 1;
  const seen = new Set<number>();
  requireEvidence(count >= 1 && count <= 5, "invalid-lighthouse-count");
  for (let i = 0; i < count; i++) {
    const field = data[cursor++];
    requireEvidence(!seen.has(field), "duplicate-lighthouse-field");
    seen.add(field);
    if (field === (token ? 2 : 0)) { // Amount / Lamports: u64 LE followed by ==, > or >=
      cursor += 8;
      requireEvidence([0, 2, 4].includes(data[cursor++]), "invalid-lighthouse-bound");
    } else if (token && (field === 3 || field === 7)) { // Delegate / CloseAuthority == None
      requireEvidence(data[cursor++] === 0 && data[cursor++] === 0, "invalid-lighthouse-authority");
    } else if (token && field === 4) { // State == Initialized
      requireEvidence(data[cursor++] === 1 && data[cursor++] === 0, "invalid-lighthouse-state");
    } else {
      requireEvidence(token && field === 8, "unsupported-lighthouse-field"); // TokenAccountOwnerIsDerived
    }
  }
  requireEvidence(cursor === data.length, "invalid-lighthouse-length");
}

export async function verifyExternalSignature(rpc: Rpc, original: string, signed: string, wallet: string,
  messageCommitment: string, economics: Record<string, unknown>) {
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

  // Compare resolved instructions including ordered accounts, global permissions and data.
  // Check all account roles separately too, covering programs and unreferenced keys.
  const additions = wire.instructions.slice(approved.instructions.length);
  const roles = new Map(approved.accounts.map(account => [account.address, account]));
  if (additions.length) {
    requireEvidence(!roles.has(lighthouse), "unexpected-lighthouse-program");
    roles.set(lighthouse, { address: lighthouse, signer: false, writable: false });
  }
  requireEvidence(wire.accounts.length === roles.size &&
    wire.accounts.every(account => isDeepStrictEqual(account, roles.get(account.address))) &&
    isDeepStrictEqual(approved.instructions, wire.instructions.slice(0, approved.instructions.length)),
    "changed-transaction-message");
  for (const ix of additions) checkAssertion(ix, (economics.effects as ManagedEffects).terms);
  return { wire, signature: getBase58Decoder().decode(after.slots[0]), lookupTables: [...tables] };
}
