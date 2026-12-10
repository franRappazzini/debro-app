import { address, getAddressEncoder, getProgramDerivedAddress } from "@solana/kit";

/**
 * Exact transfer packet validation. A user-signed transfer is accepted only
 * when its message is precisely the reviewed effect: one optional idempotent
 * destination-ATA creation, the planned token/system transfers (possibly split
 * across verified source accounts) and at most wallet-added ComputeBudget
 * limit/price instructions. Anything else is rejected before broadcast.
 */

export const ASSOCIATED_TOKEN_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
export const SYSTEM_PROGRAM = "11111111111111111111111111111111";
export const COMPUTE_BUDGET_PROGRAM = "ComputeBudget111111111111111111111111111111";

export type PacketInstruction = {
  readonly program: string;
  readonly accounts: readonly { readonly address: string; readonly signer: boolean; readonly writable: boolean }[];
  readonly data: Uint8Array;
};
export type TransferPacket = {
  readonly feePayer: string;
  readonly signers: readonly string[];
  readonly instructions: readonly PacketInstruction[];
};
export type TransferPlan = {
  readonly wallet: string;
  readonly destination: string;
  /** Token destination: derived associated token account. */
  readonly destinationAta?: string;
  readonly mint?: string;
  readonly tokenProgram?: string;
  readonly decimals?: number;
  readonly rawAtoms: string;
  /** Planned raw atoms per verified source token account, or the wallet for SOL. */
  readonly sourceAccounts: readonly { readonly address: string; readonly atoms: string }[];
  readonly createDestinationAta: boolean;
};

/** Minimal resolved-wire shape shared with `resolveV0Transaction` output. */
export type ResolvedPacket = {
  readonly feePayer: string;
  readonly signers: readonly string[];
  readonly recentBlockhash: string;
  readonly instructions: readonly PacketInstruction[];
};

/**
 * Same reviewed packet modulo wallet-added ComputeBudget instructions. Used
 * only to recognize our own landed transaction after a lost wallet response;
 * the blockhash and signer set must still be identical.
 */
export function sameTransferPacket(prepared: ResolvedPacket, candidate: ResolvedPacket): boolean {
  if (prepared.feePayer !== candidate.feePayer || prepared.recentBlockhash !== candidate.recentBlockhash ||
      prepared.signers.length !== candidate.signers.length ||
      prepared.signers.some((signer, index) => signer !== candidate.signers[index])) return false;
  const core = (packet: ResolvedPacket) => packet.instructions
    .filter(instruction => instruction.program !== COMPUTE_BUDGET_PROGRAM)
    .map(instruction => [instruction.program, instruction.accounts.map(account => [account.address, account.signer, account.writable]),
      [...instruction.data]]);
  return JSON.stringify(core(prepared)) === JSON.stringify(core(candidate));
}

export type TransferPacketReject =
  | "changed-fee-payer" | "changed-signers" | "extra-instruction" | "changed-create-account"
  | "changed-source" | "changed-destination" | "changed-mint" | "changed-authority"
  | "changed-program" | "changed-amount" | "changed-decimals" | "missing-transfer";

export type TransferPacketResult =
  | { readonly ok: true; readonly transferCount: number; readonly reason?: undefined }
  | { readonly ok: false; readonly reason: TransferPacketReject };

/** Canonical associated token account for the verified owner, mint and token program. */
export async function associatedTokenAddress(owner: string, mint: string, tokenProgram: string): Promise<string> {
  const encoder = getAddressEncoder();
  const [derived] = await getProgramDerivedAddress({ programAddress: address(ASSOCIATED_TOKEN_PROGRAM), seeds: [
    encoder.encode(address(owner)), encoder.encode(address(tokenProgram)), encoder.encode(address(mint)),
  ] });
  return derived;
}

function readU64(data: Uint8Array, offset: number): bigint {
  if (data.length < offset + 8) throw new Error("short-instruction");
  let value = BigInt(0);
  for (let index = 7; index >= 0; index--) value = value * BigInt(256) + BigInt(data[offset + index]);
  return value;
}

function same(left: string, right: string | undefined) {
  return right !== undefined && left === right;
}

/**
 * Validate the complete instruction list against the reviewed plan. Transfer
 * instructions are matched per source account, so a packet cannot move more
 * than planned from one account merely because the total matches.
 */
export function validateTransferPacket(packet: TransferPacket, plan: TransferPlan): TransferPacketResult {
  const reject = (reason: TransferPacketReject): TransferPacketResult => ({ ok: false, reason });
  if (packet.feePayer !== plan.wallet) return reject("changed-fee-payer");
  if (packet.signers.length !== 1 || packet.signers[0] !== plan.wallet) return reject("changed-signers");
  const native = plan.mint === undefined;
  if (native !== (plan.tokenProgram === undefined) || native !== (plan.destinationAta === undefined) ||
      native !== (plan.decimals === undefined)) throw new Error("invalid-plan");
  if (plan.createDestinationAta && native) throw new Error("invalid-plan");
  const remaining = new Map(plan.sourceAccounts.map(account => [account.address, BigInt(account.atoms)]));
  let transfers = 0;
  let creates = 0;
  let total = BigInt(0);
  let seenTransfer = false;
  for (const instruction of packet.instructions) {
    const { program, accounts, data } = instruction;
    if (program === COMPUTE_BUDGET_PROGRAM) {
      const limit = data.length === 5 && data[0] === 2;
      const price = data.length === 9 && data[0] === 3;
      if (!limit && !price) return reject("extra-instruction");
      continue;
    }
    if (program === ASSOCIATED_TOKEN_PROGRAM) {
      if (seenTransfer || creates > 0 || !plan.createDestinationAta || data.length !== 1 || data[0] !== 1 ||
          accounts.length !== 6) return reject("changed-create-account");
      const [payer, ata, owner, mint, system, token] = accounts;
      if (!payer.signer || !payer.writable || !same(payer.address, plan.wallet)) return reject("changed-create-account");
      if (!same(ata.address, plan.destinationAta) || !same(owner.address, plan.destination) ||
          !same(mint.address, plan.mint) || !same(system.address, SYSTEM_PROGRAM) ||
          !same(token.address, plan.tokenProgram)) return reject("changed-create-account");
      creates++;
      continue;
    }
    if (program === SYSTEM_PROGRAM) {
      if (!native || seenTransfer || data.length !== 12 || data[0] !== 2 || data[1] !== 0 || data[2] !== 0 || data[3] !== 0) {
        return reject("extra-instruction");
      }
      const [source, destination] = accounts;
      if (accounts.length !== 2 || !source.signer || !source.writable || !same(source.address, plan.wallet)) return reject("changed-source");
      if (!destination.writable || !same(destination.address, plan.destination)) return reject("changed-destination");
      const amount = readU64(data, 4);
      if (amount !== BigInt(plan.rawAtoms)) return reject("changed-amount");
      total += amount;
      transfers++;
      seenTransfer = true;
      continue;
    }
    if (!native && program === plan.tokenProgram) {
      if (data.length !== 10 || data[0] !== 12) return reject("extra-instruction");
      if (accounts.length !== 4) return reject("extra-instruction");
      const [source, mint, destination, authority] = accounts;
      const amount = readU64(data, 1);
      const decimals = data[9];
      const planned = remaining.get(source.address);
      if (!source.writable || planned === undefined) return reject("changed-source");
      if (!same(mint.address, plan.mint)) return reject("changed-mint");
      if (!destination.writable || !same(destination.address, plan.destinationAta)) return reject("changed-destination");
      if (!authority.signer || !same(authority.address, plan.wallet)) return reject("changed-authority");
      if (decimals !== plan.decimals) return reject("changed-decimals");
      if (amount <= BigInt(0) || amount > planned) return reject("changed-amount");
      remaining.set(source.address, planned - amount);
      total += amount;
      transfers++;
      seenTransfer = true;
      continue;
    }
    return reject("extra-instruction");
  }
  if (transfers === 0) return reject("missing-transfer");
  if (total !== BigInt(plan.rawAtoms)) return reject("changed-amount");
  if (!native) for (const value of remaining.values()) if (value !== BigInt(0)) return reject("changed-amount");
  if (plan.createDestinationAta !== (creates === 1)) return reject("changed-create-account");
  return { ok: true, transferCount: transfers };
}
