import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
  TOKEN_PROGRAM_ADDRESS,
  findAssociatedTokenPda,
  getTransferCheckedInstructionDataDecoder,
} from "@solana-program/token";
import { getTransferSolInstructionDataDecoder, SYSTEM_PROGRAM_ADDRESS, TRANSFER_SOL_DISCRIMINATOR } from "@solana-program/system";
import { AccountRole, address } from "@solana/kit";
import { base58Encode } from "../lib/debro-direct/address.mts";
import {
  DIRECT_DSTOCK_MINT, DIRECT_DUSDC_MINT,
} from "../lib/debro-direct/config.mts";
import {
  FAUCET_SOL_LAMPORTS,
  FAUCET_TOKEN_PROGRAM,
  FORBIDDEN_MINT_AUTHORITY,
  FORBIDDEN_UPGRADE_AUTHORITY,
} from "../lib/debro-direct/faucet/amounts.mts";
import {
  buildFaucetPayoutInstructions,
  FaucetPayoutError,
  type FaucetPayoutInput,
} from "../lib/debro-direct/faucet/payout-instructions.mts";

// Synthetic public addresses only: no key material and no live account is used.
const synthetic = (fill: number) => base58Encode(new Uint8Array(32).fill(fill));
const distributor = synthetic(11);
const recipient = synthetic(22);
const sourceDstock = synthetic(33);
const sourceDusdc = synthetic(44);
const stranger = synthetic(55);
const decodeTransfer = getTransferCheckedInstructionDataDecoder();

function input(over: Partial<FaucetPayoutInput> = {}): FaucetPayoutInput {
  return {
    distributor,
    recipient,
    tokenProgram: FAUCET_TOKEN_PROGRAM,
    sourceAccounts: [
      { mint: DIRECT_DSTOCK_MINT, address: sourceDstock, owner: distributor, balance: BigInt(2_000_000), exists: true },
      { mint: DIRECT_DUSDC_MINT, address: sourceDusdc, owner: distributor, balance: BigInt(20_000_000), exists: true },
    ],
    recipientAccounts: [
      { mint: DIRECT_DSTOCK_MINT, address: null, exists: false },
      { mint: DIRECT_DUSDC_MINT, address: null, exists: false },
    ],
    ...over,
  };
}

async function ata(mint: string): Promise<string> {
  const [derived] = await findAssociatedTokenPda({
    owner: address(recipient),
    tokenProgram: address(FAUCET_TOKEN_PROGRAM),
    mint: address(mint),
  });
  return derived;
}

async function rejects(code: string, over: Partial<FaucetPayoutInput>): Promise<void> {
  await assert.rejects(buildFaucetPayoutInstructions(input(over)), (error: unknown) =>
    error instanceof FaucetPayoutError && error.code === code);
}

const source = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("missing both ATAs: setup, two checked transfers, then exactly one native transfer", async () => {
  const result = await buildFaucetPayoutInstructions(input());
  assert.equal(result.instructions.length, 5);
  assert.equal(result.feePayer, distributor);
  assert.equal(result.authority, distributor);
  assert.equal(result.recipient, recipient);
  assert.equal(result.genesisHash, "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG");

  const setup = result.instructions.slice(0, 2);
  for (const [index, instruction] of setup.entries()) {
    assert.equal(instruction.programAddress, ASSOCIATED_TOKEN_PROGRAM_ADDRESS);
    assert.equal(instruction.accounts?.[0]?.address, distributor, "distributor pays ATA creation");
    assert.equal(instruction.accounts?.[0]?.role, AccountRole.WRITABLE_SIGNER);
    assert.equal(instruction.accounts?.[1]?.address, index === 0 ? await ata(DIRECT_DSTOCK_MINT) : await ata(DIRECT_DUSDC_MINT));
    assert.equal(instruction.accounts?.[1]?.role, AccountRole.WRITABLE);
    assert.equal(instruction.accounts?.[2]?.address, recipient);
    assert.equal(instruction.accounts?.[3]?.address, index === 0 ? DIRECT_DSTOCK_MINT : DIRECT_DUSDC_MINT);
    assert.equal(instruction.accounts?.[4]?.address, "11111111111111111111111111111111");
    assert.equal(instruction.accounts?.[5]?.address, FAUCET_TOKEN_PROGRAM);
    // CREATE_ASSOCIATED_TOKEN_IDEMPOTENT: discriminator 1 and no extra data.
    assert.equal(instruction.data?.[0], 1);
    assert.equal(instruction.data?.length, 1);
    assert.ok(!("signer" in (instruction.accounts?.[0] ?? {})), "no signer object is embedded");
  }

  const transfers = result.instructions.slice(2, 4);
  assert.ok(transfers.every((instruction) => instruction.programAddress === TOKEN_PROGRAM_ADDRESS));
  const decoded = transfers.map((instruction) => decodeTransfer.decode(instruction.data!));
  assert.deepEqual(decoded.map((item) => [item.amount, item.decimals, item.discriminator]), [
    [BigInt(2_000_000), 6, 12],
    [BigInt(20_000_000), 6, 12],
  ]);
  for (const [index, instruction] of transfers.entries()) {
    const expectedMint = index === 0 ? DIRECT_DSTOCK_MINT : DIRECT_DUSDC_MINT;
    const expectedSource = index === 0 ? sourceDstock : sourceDusdc;
    assert.equal(instruction.accounts?.[0]?.address, expectedSource);
    assert.equal(instruction.accounts?.[0]?.role, AccountRole.WRITABLE);
    assert.equal(instruction.accounts?.[1]?.address, expectedMint);
    assert.equal(instruction.accounts?.[2]?.address, await ata(expectedMint));
    assert.equal(instruction.accounts?.[2]?.role, AccountRole.WRITABLE);
    assert.equal(instruction.accounts?.[3]?.address, distributor, "distributor is the transfer authority");
    assert.equal(instruction.accounts?.[3]?.role, AccountRole.READONLY);
    assert.ok(!("signer" in (instruction.accounts?.[3] ?? {})), "address-only authority, no signer");
  }
  const sol = result.instructions[4]!;
  assert.equal(sol.programAddress, SYSTEM_PROGRAM_ADDRESS);
  assert.deepEqual(sol.accounts?.map((account) => [account.address, account.role]), [
    [distributor, AccountRole.WRITABLE_SIGNER],
    [recipient, AccountRole.WRITABLE],
  ]);
  assert.deepEqual(getTransferSolInstructionDataDecoder().decode(sol.data!), {
    discriminator: TRANSFER_SOL_DISCRIMINATOR, amount: FAUCET_SOL_LAMPORTS,
  });
  assert.ok(!("signer" in (sol.accounts?.[0] ?? {})), "address-only source, no signer object");
  assert.deepEqual(result.solTransfer, {
    source: distributor, destination: recipient, lamports: FAUCET_SOL_LAMPORTS.toString(),
  });
  assert.deepEqual(result.transfers.map((item) => [item.symbol, item.atoms, item.amount, item.decimals]), [
    ["dSTOCK", "2000000", "2", 6],
    ["dUSDC", "20000000", "20", 6],
  ]);
  assert.equal(result.transfers[0]!.destination, await ata(DIRECT_DSTOCK_MINT));
  assert.equal(result.transfers[1]!.destination, await ata(DIRECT_DUSDC_MINT));
});

test("both ATAs already exist: no duplicate creation, only two transfers", async () => {
  const result = await buildFaucetPayoutInstructions(input({
    recipientAccounts: [
      { mint: DIRECT_DSTOCK_MINT, address: await ata(DIRECT_DSTOCK_MINT), exists: true },
      { mint: DIRECT_DUSDC_MINT, address: await ata(DIRECT_DUSDC_MINT), exists: true },
    ],
  }));
  assert.equal(result.instructions.length, 3);
  assert.ok(result.instructions.slice(0, 2).every((instruction) =>
    instruction.programAddress === TOKEN_PROGRAM_ADDRESS &&
    instruction.data?.[0] === 12));
  assert.equal(result.instructions[2]!.programAddress, SYSTEM_PROGRAM_ADDRESS);
});

test("one ATA missing: one creation for that mint plus two transfers", async () => {
  const result = await buildFaucetPayoutInstructions(input({
    recipientAccounts: [
      { mint: DIRECT_DSTOCK_MINT, address: await ata(DIRECT_DSTOCK_MINT), exists: true },
      { mint: DIRECT_DUSDC_MINT, address: null, exists: false },
    ],
  }));
  assert.equal(result.instructions.length, 4);
  const setup = result.instructions[0]!;
  assert.equal(setup.programAddress, ASSOCIATED_TOKEN_PROGRAM_ADDRESS);
  assert.equal(setup.accounts?.[1]?.address, await ata(DIRECT_DUSDC_MINT));
  assert.equal(setup.accounts?.[3]?.address, DIRECT_DUSDC_MINT);
  assert.ok(result.instructions.slice(1, 3).every((instruction) => instruction.programAddress === TOKEN_PROGRAM_ADDRESS));
  assert.equal(result.instructions[3]!.programAddress, SYSTEM_PROGRAM_ADDRESS);
});

test("a supplied destination that is not the derived ATA is rejected", async () => {
  await rejects("invalid-recipient-ata", {
    recipientAccounts: [
      { mint: DIRECT_DSTOCK_MINT, address: stranger, exists: true },
      { mint: DIRECT_DUSDC_MINT, address: null, exists: false },
    ],
  });
  await rejects("invalid-recipient-ata", {
    recipientAccounts: [
      { mint: DIRECT_DSTOCK_MINT, address: null, exists: true },
      { mint: DIRECT_DUSDC_MINT, address: null, exists: false },
    ],
  });
});

test("insufficient distributor balance is rejected before any instruction is built", async () => {
  await rejects("insufficient-balance", {
    sourceAccounts: [
      { mint: DIRECT_DSTOCK_MINT, address: sourceDstock, owner: distributor, balance: BigInt(1_999_999), exists: true },
      { mint: DIRECT_DUSDC_MINT, address: sourceDusdc, owner: distributor, balance: BigInt(20_000_000), exists: true },
    ],
  });
  await rejects("invalid-source-account", {
    sourceAccounts: [
      { mint: DIRECT_DSTOCK_MINT, address: sourceDstock, owner: stranger, balance: BigInt(2_000_000), exists: true },
      { mint: DIRECT_DUSDC_MINT, address: sourceDusdc, owner: distributor, balance: BigInt(20_000_000), exists: true },
    ],
  });
  await rejects("invalid-source-account", {
    sourceAccounts: [
      { mint: DIRECT_DSTOCK_MINT, address: sourceDstock, owner: distributor, balance: BigInt(2_000_000), exists: false },
      { mint: DIRECT_DUSDC_MINT, address: sourceDusdc, owner: distributor, balance: BigInt(20_000_000), exists: true },
    ],
  });
});

test("forbidden, equal, malformed and wrong-program inputs are rejected", async () => {
  for (const bad of [FORBIDDEN_MINT_AUTHORITY, FORBIDDEN_UPGRADE_AUTHORITY,
    DIRECT_DSTOCK_MINT, DIRECT_DUSDC_MINT]) {
    await rejects("invalid-distributor", { distributor: bad });
  }
  await rejects("distributor-equals-recipient", { recipient: distributor });
  await rejects("invalid-address", { distributor: "not-an-address" });
  await rejects("invalid-address", { recipient: "not-an-address" });
  await rejects("invalid-source-account", {
    sourceAccounts: [
      { mint: DIRECT_DSTOCK_MINT, address: "bad", owner: distributor, balance: BigInt(2_000_000), exists: true },
      { mint: DIRECT_DUSDC_MINT, address: sourceDusdc, owner: distributor, balance: BigInt(20_000_000), exists: true },
    ],
  });
  await rejects("invalid-token-program", { tokenProgram: stranger });
  await rejects("invalid-mint", {
    sourceAccounts: [
      { mint: stranger, address: sourceDstock, owner: distributor, balance: BigInt(2_000_000), exists: true },
      { mint: DIRECT_DUSDC_MINT, address: sourceDusdc, owner: distributor, balance: BigInt(20_000_000), exists: true },
    ],
  });
  await rejects("invalid-mint", {
    sourceAccounts: [
      { mint: DIRECT_DSTOCK_MINT, address: sourceDstock, owner: distributor, balance: BigInt(2_000_000), exists: true },
      { mint: DIRECT_DSTOCK_MINT, address: sourceDusdc, owner: distributor, balance: BigInt(2_000_000), exists: true },
    ],
  });
});

test("output contains no key, signer object, RPC endpoint or database detail", async () => {
  const result = await buildFaucetPayoutInstructions(input());
  const rendered = JSON.stringify(result, (_key, value) =>
    typeof value === "bigint" ? value.toString() : value);
  assert.doesNotMatch(rendered, /signer|privateKey|secret|https?:\/\/|postgres|neon/iu);
  const builder = source("lib/debro-direct/faucet/payout-instructions.mts");
  assert.doesNotMatch(builder, /process\.env|DISTRIBUTOR_KEY|generateKeyPair|createSignerFromKeypair|Keypair/u);
  assert.doesNotMatch(builder, /sendTransaction|signTransaction|simulateTransaction|requestAirdrop|getLatestBlockhash|createSolanaRpc|postgres\(/u);
  assert.match(builder, /getTransferCheckedInstruction/u);
  assert.match(builder, /getCreateAssociatedTokenIdempotentInstructionDataEncoder/u);
  assert.match(builder, /getTransferSolInstruction/u);
});

test("the native leg is always exactly 50,000,000 lamports and is never caller-selectable", async () => {
  const result = await buildFaucetPayoutInstructions(input());
  assert.equal(result.instructions.filter((ix) => ix.programAddress === SYSTEM_PROGRAM_ADDRESS).length, 1);
  assert.equal(result.solTransfer.lamports, "50000000");
  assert.equal(result.solTransfer.destination, recipient);
  const builder = source("lib/debro-direct/faucet/payout-instructions.mts");
  assert.doesNotMatch(builder, /input\.(solAmount|lamports|solLamports)/u);
  assert.doesNotMatch(builder, /BigInt\(request|from\("sol/u);
});

test("the claim route delegates to the server entry point for payout", () => {
  const route = source("app/api/debro-direct/faucet/claim/route.ts");
  assert.match(route, /executeFaucetRequest/u);
  assert.doesNotMatch(route, /payout-instructions|buildFaucetPayoutInstructions/u);
  const statusRoute = source("app/api/debro-direct/faucet/status/route.ts");
  assert.match(statusRoute, /storageStatus/u);
  assert.match(statusRoute, /no-store/u);
});
