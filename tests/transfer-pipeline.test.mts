import test from "node:test";
import assert from "node:assert/strict";
import { ASSOCIATED_TOKEN_PROGRAM_ADDRESS, findAssociatedTokenPda } from "@solana-program/token";
import { address } from "@solana/kit";
import { associatedTokenAddress, sameTransferPacket, validateTransferPacket, type TransferPacket, type TransferPlan } from "../lib/transactions/transfer-pipeline.mts";

const wallet = "SysvarC1ock11111111111111111111111111111111";
const destination = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const mint = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const tokenProgram = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const source1 = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
const source2 = "So11111111111111111111111111111111111111112";
const system = "11111111111111111111111111111111";
const computeBudget = "ComputeBudget111111111111111111111111111111";

function u64(value: bigint | number | string) {
  const out = new Uint8Array(8);
  let remaining = BigInt(value);
  for (let index = 0; index < 8; index++) { out[index] = Number(remaining & BigInt(255)); remaining >>= BigInt(8); }
  return out;
}
type AccountMeta = { address: string; signer: boolean; writable: boolean };
const meta = (address: string, signer = false, writable = false): AccountMeta => ({ address, signer, writable });
const instruction = (program: string, accounts: AccountMeta[], data: number[]) => ({ program, accounts, data: Uint8Array.from(data) });
const createAta = (payer: string, ata: string, owner: string, targetMint: string, program = tokenProgram) =>
  instruction("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL", [meta(payer, true, true), meta(ata, false, true), meta(owner), meta(targetMint),
    meta(system), meta(program)], [1]);
const transferChecked = (source: string, targetMint: string, ata: string, authority: string, amount: number, decimals = 6) =>
  instruction(tokenProgram, [meta(source, false, true), meta(targetMint), meta(ata, false, true), meta(authority, true)], [12, ...u64(amount), decimals]);
const transferSol = (source: string, target: string, amount: number) =>
  instruction(system, [meta(source, true, true), meta(target, false, true)], [2, 0, 0, 0, ...u64(amount)]);

type TokenPlan = TransferPlan & { destinationAta: string; mint: string; tokenProgram: string; decimals: number };
async function tokenPlan(overrides: Partial<TransferPlan> = {}): Promise<TokenPlan> {
  const destinationAta = await associatedTokenAddress(destination, mint, tokenProgram);
  return { wallet, destination, destinationAta, mint, tokenProgram, decimals: 6, rawAtoms: "300",
    sourceAccounts: [{ address: source1, atoms: "200" }, { address: source2, atoms: "100" }],
    createDestinationAta: true, ...overrides } as TokenPlan;
}
async function tokenPacket(plan: TokenPlan, patch: { instructions?: unknown[]; feePayer?: string; signers?: string[] } = {}): Promise<TransferPacket> {
  return { feePayer: patch.feePayer ?? wallet, signers: patch.signers ?? [wallet],
    instructions: (patch.instructions ?? [createAta(wallet, plan.destinationAta, destination, mint),
      transferChecked(source1, mint, plan.destinationAta, wallet, 200), transferChecked(source2, mint, plan.destinationAta, wallet, 100)]) as TransferPacket["instructions"] };
}

test("the derived associated token address matches the token program's canonical PDA", async () => {
  const [expected] = await findAssociatedTokenPda({ owner: address(destination), mint: address(mint), tokenProgram: address(tokenProgram) });
  assert.equal(await associatedTokenAddress(destination, mint, tokenProgram), expected);
  assert.equal(ASSOCIATED_TOKEN_PROGRAM_ADDRESS, "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
});

test("an exact create plus per-source transferChecked packet is accepted", async () => {
  const plan = await tokenPlan();
  assert.deepEqual(validateTransferPacket(await tokenPacket(plan), plan), { ok: true, transferCount: 2 });
});

test("wallet-added ComputeBudget limit and price instructions are allowed", async () => {
  const plan = await tokenPlan({ createDestinationAta: false });
  const packet = await tokenPacket(plan, { instructions: [
    instruction(computeBudget, [meta(wallet, true, true)], [2, 0x40, 0x42, 0x0f, 0x00]),
    transferChecked(source1, mint, plan.destinationAta, wallet, 200),
    transferChecked(source2, mint, plan.destinationAta, wallet, 100),
    instruction(computeBudget, [meta(wallet, true, true)], [3, 0, 0, 0, 0, 0, 0, 0, 0]),
  ] });
  assert.equal(validateTransferPacket(packet, plan).ok, true);
});

test("extra, unplanned or altered instructions are rejected", async () => {
  const plan = await tokenPlan();
  const cases: [string, Awaited<ReturnType<typeof tokenPacket>>, string][] = [
    ["unknown program", await tokenPacket(plan, { instructions: [createAta(wallet, plan.destinationAta, destination, mint),
      transferChecked(source1, mint, plan.destinationAta, wallet, 200), transferChecked(source2, mint, plan.destinationAta, wallet, 100),
      instruction("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr", [], [])] }), "extra-instruction"],
    ["other compute budget", await tokenPacket(plan, { instructions: [createAta(wallet, plan.destinationAta, destination, mint),
      transferChecked(source1, mint, plan.destinationAta, wallet, 200), transferChecked(source2, mint, plan.destinationAta, wallet, 100),
      instruction(computeBudget, [], [1])] }), "extra-instruction"],
    ["unplanned source", await tokenPacket(plan, { instructions: [createAta(wallet, plan.destinationAta, destination, mint),
      transferChecked(source2, mint, plan.destinationAta, wallet, 100), transferChecked(source2, mint, plan.destinationAta, wallet, 100)] }), "changed-amount"],
    ["wrong destination", await tokenPacket(plan, { instructions: [createAta(wallet, plan.destinationAta, destination, mint),
      transferChecked(source1, mint, source1, wallet, 200), transferChecked(source2, mint, plan.destinationAta, wallet, 100)] }), "changed-destination"],
    ["wrong authority", await tokenPacket(plan, { instructions: [createAta(wallet, plan.destinationAta, destination, mint),
      transferChecked(source1, mint, plan.destinationAta, destination, 200), transferChecked(source2, mint, plan.destinationAta, wallet, 100)] }), "changed-authority"],
    ["wrong mint", await tokenPacket(plan, { instructions: [createAta(wallet, plan.destinationAta, destination, mint),
      transferChecked(source1, source1, plan.destinationAta, wallet, 200), transferChecked(source2, mint, plan.destinationAta, wallet, 100)] }), "changed-mint"],
    ["wrong decimals", await tokenPacket(plan, { instructions: [createAta(wallet, plan.destinationAta, destination, mint),
      transferChecked(source1, mint, plan.destinationAta, wallet, 200, 9), transferChecked(source2, mint, plan.destinationAta, wallet, 100)] }), "changed-decimals"],
    ["over one source", await tokenPacket(plan, { instructions: [createAta(wallet, plan.destinationAta, destination, mint),
      transferChecked(source1, mint, plan.destinationAta, wallet, 201), transferChecked(source2, mint, plan.destinationAta, wallet, 100)] }), "changed-amount"],
    ["missing create", await tokenPacket(plan, { instructions: [transferChecked(source1, mint, plan.destinationAta, wallet, 200),
      transferChecked(source2, mint, plan.destinationAta, wallet, 100)] }), "changed-create-account"],
    ["wrong ATA", await tokenPacket(plan, { instructions: [createAta(wallet, source1, destination, mint),
      transferChecked(source1, mint, plan.destinationAta, wallet, 200), transferChecked(source2, mint, plan.destinationAta, wallet, 100)] }), "changed-create-account"],
  ];
  for (const [name, packet, reason] of cases) {
    const result = validatePacket(packet, plan);
    assert.equal(result.ok, false, name);
    assert.equal(result.reason, reason, name);
  }
  function validatePacket(packet: TransferPacket, plan: TransferPlan) {
    return validateTransferPacket(packet, plan);
  }
  // A create instruction the plan does not expect is rejected even when the
  // transfer itself is exact.
  const noCreatePlan = await tokenPlan({ createDestinationAta: false });
  assert.equal(validateTransferPacket(await tokenPacket(noCreatePlan), noCreatePlan).reason, "changed-create-account");
});

test("fee payer and signer set are exact", async () => {
  const plan = await tokenPlan();
  assert.equal(validateTransferPacket(await tokenPacket(plan, { feePayer: destination }), plan).reason, "changed-fee-payer");
  assert.equal(validateTransferPacket(await tokenPacket(plan, { signers: [destination] }), plan).reason, "changed-signers");
  assert.equal(validateTransferPacket(await tokenPacket(plan, { signers: [wallet, destination] }), plan).reason, "changed-signers");
});

test("a native transfer is one exact system transfer", () => {
  const plan: TransferPlan = { wallet, destination, rawAtoms: "500",
    sourceAccounts: [{ address: wallet, atoms: "500" }], createDestinationAta: false };
  assert.equal(validateTransferPacket({ feePayer: wallet, signers: [wallet],
    instructions: [transferSol(wallet, destination, 500)] }, plan).ok, true);
  assert.equal(validateTransferPacket({ feePayer: wallet, signers: [wallet],
    instructions: [transferSol(wallet, wallet, 500)] }, plan).reason, "changed-destination");
  assert.equal(validateTransferPacket({ feePayer: wallet, signers: [wallet],
    instructions: [transferSol(wallet, destination, 499)] }, plan).reason, "changed-amount");
  assert.equal(validateTransferPacket({ feePayer: wallet, signers: [wallet],
    instructions: [transferSol(wallet, destination, 500), transferSol(wallet, destination, 1)] }, plan).reason, "extra-instruction");
});

test("history matching tolerates wallet-added ComputeBudget but not changed transfer", () => {
  const blockhash = "GfVcyD5fWFJ6hRm8bsy7CoVPsLSoJhtJKRJYk8T2VVFN";
  const packet = (instructions: ReturnType<typeof transferChecked>[]) => ({ feePayer: wallet, signers: [wallet], recentBlockhash: blockhash, instructions });
  const transfer = transferChecked(source1, mint, source1, wallet, 200);
  const base = packet([transfer]);
  const withBudget = packet([instruction(computeBudget, [], [2, 0x40, 0x42, 0x0f, 0x00]), transfer]);
  assert.equal(sameTransferPacket(base, withBudget), true);
  assert.equal(sameTransferPacket(base, packet([transferChecked(source1, mint, source1, wallet, 199)])), false);
  assert.equal(sameTransferPacket(base, { ...base, feePayer: destination }), false);
  assert.equal(sameTransferPacket(base, { ...base, recentBlockhash: "11111111111111111111111111111111" }), false);
});

test("a packet with no transfer is rejected", async () => {
  const plan = await tokenPlan({ createDestinationAta: false });
  assert.equal(validateTransferPacket({ feePayer: wallet, signers: [wallet], instructions: [] }, plan).reason, "missing-transfer");
});
