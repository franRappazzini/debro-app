import { createPublicKey, verify } from "node:crypto";
import {
  AccountRole, createTransactionMessage, getCompiledTransactionMessageDecoder, getCompiledTransactionMessageEncoder,
  setTransactionMessageComputeUnitLimit, setTransactionMessageComputeUnitPrice, type Instruction,
} from "@debro-direct/solana-kit";
import { base58Decode, base58Encode } from "./address.mts";

const computeBudgetProgram = "ComputeBudget111111111111111111111111111111";

export function withCanonicalComputeBudget(instructions: readonly Instruction[]): readonly Instruction[] {
  if (instructions.some(ix => ix.programAddress === computeBudgetProgram)) throw new Error("unexpected-compute-budget");
  const budget = setTransactionMessageComputeUnitPrice(
    BigInt(1_000), setTransactionMessageComputeUnitLimit(1_000_000, createTransactionMessage({ version: 0 })),
  );
  return [...budget.instructions, ...instructions];
}

export function parseUnsignedTrade(encoded: string, payer: string) {
  const bytes = decodeWire(encoded);
  if (!bytes || bytes[0] !== 1 || bytes.subarray(1, 65).some(Boolean)) throw new Error("invalid-unsigned-wire");
  const messageBytes = bytes.subarray(65);
  const message = getCompiledTransactionMessageDecoder().decode(messageBytes);
  if (message.version !== 0 || (message.addressTableLookups?.length ?? 0) !== 0 ||
    message.header.numSignerAccounts !== 1 || message.header.numReadonlySignerAccounts !== 0 ||
    message.staticAccounts[0] !== payer ||
    !Buffer.from(getCompiledTransactionMessageEncoder().encode(message)).equals(messageBytes)) {
    throw new Error("invalid-message-accounts");
  }
  return { bytes, messageBytes, message };
}

export function assertCompiledTrade(
  message: ReturnType<typeof parseUnsignedTrade>["message"], allowed: readonly Instruction[],
) {
  const { staticAccounts: keys, instructions, header } = message;
  const writable = new Set<string>([keys[0]]);
  const declared = new Set<string>([keys[0]]);
  for (const instruction of allowed) {
    declared.add(instruction.programAddress);
    for (const account of instruction.accounts ?? []) {
      declared.add(account.address);
      if (account.role === AccountRole.WRITABLE || account.role === AccountRole.WRITABLE_SIGNER) {
        writable.add(account.address);
      }
    }
  }
  const readonlyStart = keys.length - header.numReadonlyNonSignerAccounts;
  if (declared.size !== keys.length || new Set(keys).size !== keys.length || instructions.length !== allowed.length ||
    keys.some((key, index) => !declared.has(key) || writable.has(key) !== (index < readonlyStart)) ||
    instructions.some((instruction, index) => {
      const expected = allowed[index];
      return keys[instruction.programAddressIndex] !== expected.programAddress ||
        !instruction.data || !expected.data || !Buffer.from(instruction.data).equals(Buffer.from(expected.data)) ||
        instruction.accountIndices?.length !== expected.accounts?.length ||
        instruction.accountIndices?.some((keyIndex, slot) => keys[keyIndex] !== expected.accounts?.[slot].address);
    })) throw new Error("unexpected-compiled-accounts");
}

function decodeWire(encoded: string): Buffer | null {
  if (encoded.length > 1644 || encoded.length < 88) return null;
  const bytes = Buffer.from(encoded, "base64");
  return bytes.length <= 1232 && bytes.toString("base64") === encoded ? bytes : null;
}

export function verifiedTradeSignature(signed: string, unsigned: string, payer: string): string | null {
  const wire = decodeWire(signed);
  if (!wire || wire[0] !== 1) return null;
  const { bytes, messageBytes } = parseUnsignedTrade(unsigned, payer);
  if (wire.length !== bytes.length || !wire.subarray(65).equals(messageBytes)) return null;
  const publicBytes = base58Decode(payer);
  if (!publicBytes || publicBytes.length !== 32) return null;
  const key = createPublicKey({
    key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), publicBytes]),
    format: "der",
    type: "spki",
  });
  const signature = wire.subarray(1, 65);
  return verify(null, messageBytes, key, signature) ? base58Encode(signature) : null;
}
