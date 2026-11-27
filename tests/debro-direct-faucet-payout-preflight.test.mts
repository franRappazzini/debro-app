/**
 * Offline unit tests for the read-only payout preflight. Every RPC dependency
 * is injected and mocked: no live Devnet call, database, signer or send path.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import { getTransferSolInstructionDataDecoder, SYSTEM_PROGRAM_ADDRESS, TRANSFER_SOL_DISCRIMINATOR } from "@solana-program/system";
import {
  ASSOCIATED_TOKEN_PROGRAM_ADDRESS, TOKEN_PROGRAM_ADDRESS, findAssociatedTokenPda,
  getTransferCheckedInstructionDataDecoder,
} from "@solana-program/token";
import { address } from "@solana/kit";
import { base58Decode, base58Encode } from "../lib/debro-direct/address.mts";
import {
  DIRECT_DEVNET_GENESIS_HASH, DIRECT_DSTOCK_MINT, DIRECT_DUSDC_MINT,
} from "../lib/debro-direct/config.mts";
import {
  FAUCET_SOL_LAMPORTS, FAUCET_TOKEN_PROGRAM, FORBIDDEN_MINT_AUTHORITY, MIN_DISTRIBUTOR_LAMPORTS,
} from "../lib/debro-direct/faucet/amounts.mts";
import { DEFAULT_CLAIM_POLICY } from "../lib/debro-direct/faucet/policy.mts";

// Next.js supplies `server-only` during builds; plain Node needs this shim to
// load the server-only preflight module in an offline unit test.
import { resolve as resolveServerOnly } from "./fixtures/server-only-loader.mjs";
registerHooks({ resolve: resolveServerOnly });
const {
  FAUCET_DISTRIBUTOR_ADDRESS, FAUCET_ESTIMATED_FEE_LAMPORTS, preflightFaucetPayout,
} = await import("../lib/debro-direct/faucet/payout-preflight.mts");
type FaucetPreflightInput = import("../lib/debro-direct/faucet/payout-preflight.mts").FaucetPreflightInput;

const recipient = base58Encode(new Uint8Array(32).fill(22));
const stranger = base58Encode(new Uint8Array(32).fill(44));
const systemProgram = "11111111111111111111111111111111";
const decodeTransfer = getTransferCheckedInstructionDataDecoder();

type Symbol = "dSTOCK" | "dUSDC";

interface AccountState {
  readonly mint?: string;
  readonly owner?: string;
  readonly amount?: bigint;
  readonly program?: string;
  readonly state?: number;
  readonly exists?: boolean;
  /** Raw getAccountInfo shape, used for an unallocated prefunded ATA and its invalid variants. */
  readonly account?: {
    readonly data?: [string, string];
    readonly executable?: boolean;
    readonly lamports?: bigint;
    readonly owner?: string;
    readonly space?: number;
  };
}

interface Fixture {
  readonly genesisHash?: string;
  readonly lamports?: bigint;
  readonly rent?: bigint;
  readonly source?: Partial<Record<Symbol, AccountState>>;
  readonly recipient?: Partial<Record<Symbol, AccountState>>;
  readonly mintOwner?: string;
  readonly mintAuthority?: string;
  readonly fail?: "getGenesisHash" | "getAccountInfo" | "getBalance" | "getMinimumBalanceForRentExemption";
}

function mintData(authority: string): string {
  const bytes = Buffer.alloc(82);
  bytes.writeUInt32LE(1, 0);
  Buffer.from(base58Decode(authority)!).copy(bytes, 4);
  bytes.writeBigUInt64LE(BigInt(2_000_000_000), 36);
  bytes[44] = 6;
  bytes[45] = 1;
  bytes.writeUInt32LE(0, 46);
  return bytes.toString("base64");
}

function tokenData(mint: string, owner: string, amount: bigint, state: number): string {
  const bytes = Buffer.alloc(165);
  Buffer.from(base58Decode(mint)!).copy(bytes, 0);
  Buffer.from(base58Decode(owner)!).copy(bytes, 32);
  bytes.writeBigUInt64LE(amount, 64);
  bytes[108] = state;
  return bytes.toString("base64");
}

function account(data: string, owner: string, space: number) {
  return {
    data: [data, "base64"] as [string, string],
    executable: false, lamports: BigInt(1), owner, space: BigInt(space),
  };
}

async function fixture(fixtureInput: Fixture = {}) {
  const accounts = new Map<string, ReturnType<typeof account> | null>();
  const sourceAtas: Record<string, string> = {};
  const recipientAtas: Record<string, string> = {};
  for (const token of [
    { symbol: "dSTOCK", mint: DIRECT_DSTOCK_MINT, atoms: BigInt(2_000_000) },
    { symbol: "dUSDC", mint: DIRECT_DUSDC_MINT, atoms: BigInt(20_000_000) },
  ] as const) {
    const [sourceAta] = await findAssociatedTokenPda({
      owner: address(FAUCET_DISTRIBUTOR_ADDRESS), tokenProgram: address(FAUCET_TOKEN_PROGRAM),
      mint: address(token.mint),
    });
    const [recipientAta] = await findAssociatedTokenPda({
      owner: address(recipient), tokenProgram: address(FAUCET_TOKEN_PROGRAM),
      mint: address(token.mint),
    });
    sourceAtas[token.symbol] = sourceAta;
    recipientAtas[token.symbol] = recipientAta;
    accounts.set(token.mint, account(
      mintData(fixtureInput.mintAuthority ?? FORBIDDEN_MINT_AUTHORITY),
      fixtureInput.mintOwner ?? FAUCET_TOKEN_PROGRAM, 82,
    ));

    const source = fixtureInput.source?.[token.symbol];
    accounts.set(sourceAta, source?.exists === false ? null : account(
      tokenData(source?.mint ?? token.mint, source?.owner ?? FAUCET_DISTRIBUTOR_ADDRESS,
        source?.amount ?? token.atoms, source?.state ?? 1),
      source?.program ?? FAUCET_TOKEN_PROGRAM, 165,
    ));

    const destination = fixtureInput.recipient?.[token.symbol];
    if (destination?.account) {
      const override = destination.account;
      accounts.set(recipientAta, {
        data: override.data ?? ["", "base64"],
        executable: override.executable ?? false,
        lamports: override.lamports ?? BigInt(1),
        owner: override.owner ?? systemProgram,
        space: BigInt(override.space ?? 0),
      });
    } else {
      accounts.set(recipientAta, destination?.exists !== true ? null : account(
        tokenData(destination.mint ?? token.mint, destination.owner ?? recipient,
          destination.amount ?? BigInt(0), destination.state ?? 1),
        destination.program ?? FAUCET_TOKEN_PROGRAM, 165,
      ));
    }
  }

  const calls: Record<string, number> = {
    getGenesisHash: 0, getAccountInfo: 0, getBalance: 0, getMinimumBalanceForRentExemption: 0,
  };
  const rpc = {
    getGenesisHash: () => ({ send: async () => {
      calls.getGenesisHash! += 1;
      if (fixtureInput.fail === "getGenesisHash") throw new Error("rpc failure");
      return fixtureInput.genesisHash ?? DIRECT_DEVNET_GENESIS_HASH;
    } }),
    getAccountInfo: (key: string) => ({ send: async () => {
      calls.getAccountInfo! += 1;
      if (fixtureInput.fail === "getAccountInfo") throw new Error("rpc failure");
      return { context: { slot: 1 }, value: accounts.get(String(key)) ?? null };
    } }),
    getBalance: () => ({ send: async () => {
      calls.getBalance! += 1;
      if (fixtureInput.fail === "getBalance") throw new Error("rpc failure");
      return { context: { slot: 1 }, value: fixtureInput.lamports ?? MIN_DISTRIBUTOR_LAMPORTS };
    } }),
    getMinimumBalanceForRentExemption: () => ({ send: async () => {
      calls.getMinimumBalanceForRentExemption! += 1;
      if (fixtureInput.fail === "getMinimumBalanceForRentExemption") throw new Error("rpc failure");
      return fixtureInput.rent ?? BigInt(2_000_000);
    } }),
    getProgramAccounts: () => ({ send: async () => [] }),
  } as unknown as FaucetPreflightInput["rpc"];

  return { rpc, calls, sourceAtas, recipientAtas };
}

async function run(fixtureInput: Fixture = {}) {
  const mocked = await fixture(fixtureInput);
  const result = await preflightFaucetPayout({
    rpc: mocked.rpc, distributor: FAUCET_DISTRIBUTOR_ADDRESS, recipient,
  });
  return { ...mocked, result };
}

const source = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("healthy distributor and recipient accounts prepare two offline transfers", async () => {
  const { result, calls } = await run({
    recipient: { dSTOCK: { exists: true }, dUSDC: { exists: true } },
  });
  assert.equal(result.status, "ready");
  if (result.status !== "ready") return;
  assert.equal(result.genesisHash, DIRECT_DEVNET_GENESIS_HASH);
  assert.equal(result.distributor, FAUCET_DISTRIBUTOR_ADDRESS);
  assert.equal(result.recipient, recipient);
  assert.equal(result.status, "ready");
  assert.equal(result.ataCreationRequired, false);
  assert.equal(result.missingRecipientAtaCount, 0);
  assert.deepEqual(result.sourceAccounts.map((item) => [item.balance, item.owner, item.programAddress, item.state]), [
    [BigInt(2_000_000), FAUCET_DISTRIBUTOR_ADDRESS, FAUCET_TOKEN_PROGRAM, 1],
    [BigInt(20_000_000), FAUCET_DISTRIBUTOR_ADDRESS, FAUCET_TOKEN_PROGRAM, 1],
  ]);
  assert.deepEqual(result.recipientAccounts.map((item) => [item.exists, item.address]), [
    [true, result.recipientAccounts[0]!.derivedAddress],
    [true, result.recipientAccounts[1]!.derivedAddress],
  ]);
  assert.equal(result.payout.instructions.length, 3);
  assert.ok(result.payout.instructions.slice(0, 2).every((item) => item.programAddress === TOKEN_PROGRAM_ADDRESS));
  assert.deepEqual(result.payout.instructions.slice(0, 2).map((item) => decodeTransfer.decode(item.data!)).map((item) => item.amount), [
    BigInt(2_000_000), BigInt(20_000_000),
  ]);
  assert.equal(result.payout.feePayer, FAUCET_DISTRIBUTOR_ADDRESS);
  const sol = result.payout.instructions[2]!;
  assert.equal(sol.programAddress, SYSTEM_PROGRAM_ADDRESS);
  assert.deepEqual(getTransferSolInstructionDataDecoder().decode(sol.data!), {
    discriminator: TRANSFER_SOL_DISCRIMINATOR, amount: FAUCET_SOL_LAMPORTS,
  });
  assert.deepEqual(result.payout.solTransfer, {
    source: FAUCET_DISTRIBUTOR_ADDRESS, destination: recipient, lamports: FAUCET_SOL_LAMPORTS.toString(),
  });
  assert.ok(calls.getMinimumBalanceForRentExemption! >= 1, "rent exemption is read from RPC");
});

test("recipient missing both ATAs: creation instructions precede the two transfers", async () => {
  const { result } = await run();
  assert.equal(result.status, "ready");
  if (result.status !== "ready") return;
  assert.equal(result.ataCreationRequired, true);
  assert.equal(result.missingRecipientAtaCount, 2);
  assert.deepEqual(result.recipientAccounts.map((item) => item.address), [null, null]);
  assert.equal(result.payout.instructions.length, 5);
  const setup = result.payout.instructions.slice(0, 2);
  assert.deepEqual(setup.map((item) => item.programAddress), [
    ASSOCIATED_TOKEN_PROGRAM_ADDRESS, ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
  ]);
  assert.deepEqual(setup.map((item) => item.accounts?.[1]?.address), result.recipientAccounts.map((item) => item.derivedAddress));
});

test("recipient missing one ATA: exactly one creation instruction", async () => {
  const { result } = await run({ recipient: { dSTOCK: { exists: true } } });
  assert.equal(result.status, "ready");
  if (result.status !== "ready") return;
  assert.equal(result.ataCreationRequired, true);
  assert.equal(result.missingRecipientAtaCount, 1);
  assert.equal(result.payout.instructions.length, 4);
  assert.equal(result.payout.instructions[0]!.programAddress, ASSOCIATED_TOKEN_PROGRAM_ADDRESS);
  assert.deepEqual(result.payout.instructions.slice(1, 3).map((item) => item.programAddress), [
    TOKEN_PROGRAM_ADDRESS, TOKEN_PROGRAM_ADDRESS,
  ]);
  assert.equal(result.payout.instructions[3]!.programAddress, SYSTEM_PROGRAM_ADDRESS);
});

test("a prefunded canonical ATA counts as missing and still prepares idempotent creation", async () => {
  const { result, recipientAtas } = await run({ recipient: { dSTOCK: { account: {} } } });
  assert.equal(result.status, "ready");
  if (result.status !== "ready") return;
  assert.equal(result.missingRecipientAtaCount, 2);
  assert.equal(result.ataCreationRequired, true);
  assert.deepEqual(result.recipientAccounts.map((item) => [item.exists, item.address, item.derivedAddress]), [
    [false, null, recipientAtas.dSTOCK],
    [false, null, recipientAtas.dUSDC],
  ]);
  assert.equal(result.payout.instructions.length, 5);
  assert.equal(result.payout.instructions[0]!.programAddress, ASSOCIATED_TOKEN_PROGRAM_ADDRESS);
  assert.equal(result.payout.instructions[0]!.accounts?.[1]?.address, recipientAtas.dSTOCK);
});

test("a prefunded ATA with a wrong owner, stray data or executable state fails closed", async () => {
  const cases = [
    ["wrong program owner", { owner: stranger }, "invalid-token-program"],
    ["system owner with data", { data: ["AA==", "base64"] as [string, string], space: 1 }, "recipient-account-invalid"],
    ["executable account", { executable: true }, "recipient-account-invalid"],
    ["zero lamports", { lamports: BigInt(0) }, "recipient-account-invalid"],
    ["token owner with malformed data", {
      owner: FAUCET_TOKEN_PROGRAM, data: ["AA==", "base64"] as [string, string], space: 1,
    }, "recipient-account-invalid"],
  ] as const;
  for (const [label, account, reason] of cases) {
    const { result } = await run({ recipient: { dSTOCK: { account } } });
    assert.deepEqual(result, { status: "unavailable", reason }, label);
  }
});

test("a wrong token-program owner is rejected for either source or recipient", async () => {
  const badSource = await run({ source: { dSTOCK: { program: systemProgram } } });
  assert.deepEqual(badSource.result, { status: "unavailable", reason: "invalid-token-program" });
  const badRecipient = await run({ recipient: { dSTOCK: { exists: true, program: systemProgram } } });
  // A System-owned account with token data is not a valid unallocated prefunded ATA.
  assert.deepEqual(badRecipient.result, { status: "unavailable", reason: "recipient-account-invalid" });
});

test("a wrong token mint is rejected for either source or recipient", async () => {
  const badSource = await run({ source: { dSTOCK: { mint: DIRECT_DUSDC_MINT } } });
  assert.deepEqual(badSource.result, { status: "unavailable", reason: "source-account-invalid" });
  const badRecipient = await run({ recipient: { dSTOCK: { exists: true, mint: DIRECT_DUSDC_MINT } } });
  assert.deepEqual(badRecipient.result, { status: "unavailable", reason: "recipient-account-invalid" });
});

test("a wrong token-account authority is rejected for either source or recipient", async () => {
  const badSource = await run({ source: { dSTOCK: { owner: stranger } } });
  assert.deepEqual(badSource.result, { status: "unavailable", reason: "source-account-invalid" });
  const badRecipient = await run({ recipient: { dSTOCK: { exists: true, owner: stranger } } });
  assert.deepEqual(badRecipient.result, { status: "unavailable", reason: "recipient-account-invalid" });
});

test("a missing source account and malformed mint facts fail closed", async () => {
  const missing = await run({ source: { dUSDC: { exists: false } } });
  assert.deepEqual(missing.result, { status: "unavailable", reason: "source-account-missing" });
  const badMint = await run({ mintAuthority: stranger, recipient: { dSTOCK: { exists: true } } });
  assert.deepEqual(badMint.result, { status: "unavailable", reason: "mint-verification-failed" });
});

test("insufficient token balances are rejected below either fixed amount", async () => {
  const lowStock = await run({ source: { dSTOCK: { amount: BigInt(1_999_999) } } });
  assert.deepEqual(lowStock.result, { status: "unavailable", reason: "insufficient-token-balance" });
  const lowUsdc = await run({ source: { dUSDC: { amount: BigInt(19_999_999) } } });
  assert.deepEqual(lowUsdc.result, { status: "unavailable", reason: "insufficient-token-balance" });
});

test("SOL must cover the payout, floor, RPC-priced ATA rent and reserve", async () => {
  const aboveFloorBelowCost = await run({
    lamports: MIN_DISTRIBUTOR_LAMPORTS, rent: BigInt(6_000_000),
  });
  assert.deepEqual(aboveFloorBelowCost.result, { status: "unavailable", reason: "insufficient-sol" });
  const belowFloor = await run({ lamports: MIN_DISTRIBUTOR_LAMPORTS - BigInt(1) });
  assert.deepEqual(belowFloor.result, { status: "unavailable", reason: "insufficient-sol" });
  const noSolPayoutBudget = await run({
    lamports: FAUCET_SOL_LAMPORTS + BigInt(2_000_000), rent: BigInt(2_000_000),
  });
  assert.deepEqual(noSolPayoutBudget.result, { status: "unavailable", reason: "insufficient-sol" });

  const funded = await run({ lamports: MIN_DISTRIBUTOR_LAMPORTS, rent: BigInt(2_000_000) });
  assert.equal(funded.result.status, "ready");
  if (funded.result.status !== "ready") return;
  assert.equal(funded.result.rentExemptionLamports, "2000000");
  assert.equal(
    funded.result.estimatedCostLamports,
    (FAUCET_SOL_LAMPORTS + FAUCET_ESTIMATED_FEE_LAMPORTS + BigInt(4_000_000)).toString(),
    "the estimated cost includes the fixed 50,000,000-lamport payout",
  );
  assert.ok(FAUCET_SOL_LAMPORTS === BigInt(50_000_000));
});

test("incorrect network and RPC failures fail closed with safe reasons", async () => {
  const wrongNetwork = await run({ genesisHash: "not-devnet" });
  assert.deepEqual(wrongNetwork.result, { status: "unavailable", reason: "incorrect-network" });
  for (const fail of ["getAccountInfo", "getBalance", "getMinimumBalanceForRentExemption"] as const) {
    const failed = await run({ fail });
    assert.deepEqual(failed.result, { status: "unavailable", reason: "rpc-failure" }, `failure at ${fail}`);
    assert.doesNotMatch(JSON.stringify(failed.result), /rpc failure/u, "no RPC detail leaks");
  }
});

test("an unauthorized distributor or recipient is rejected before any RPC read", async () => {
  const mocked = await fixture();
  for (const distributor of [stranger, FORBIDDEN_MINT_AUTHORITY, DIRECT_DSTOCK_MINT, "bad-address"]) {
    const result = await preflightFaucetPayout({ rpc: mocked.rpc, distributor, recipient });
    assert.deepEqual(result, { status: "unavailable", reason: "invalid-distributor" });
  }
  const self = await preflightFaucetPayout({
    rpc: mocked.rpc, distributor: FAUCET_DISTRIBUTOR_ADDRESS, recipient: FAUCET_DISTRIBUTOR_ADDRESS,
  });
  assert.deepEqual(self, { status: "unavailable", reason: "invalid-recipient" });
  assert.equal(mocked.calls.getGenesisHash, 0, "identity is checked before the network");
});

test("preflight performs no signing, sending, key access or database write", () => {
  const preflightSource = source("lib/debro-direct/faucet/payout-preflight.mts");
  assert.match(preflightSource, /preflightFaucetPayout/u);
  assert.doesNotMatch(preflightSource, /process\.env|DISTRIBUTOR_KEY|generateKeyPair|Keypair|createSignerFromKeypair/u);
  assert.doesNotMatch(preflightSource, /sendTransaction|signTransaction|signAndSendTransaction|simulateTransaction|requestAirdrop|getLatestBlockhash/u);
  assert.doesNotMatch(preflightSource, /postgres\(|durable-store|database\.mts|\.insert\(/u);
  assert.match(preflightSource, /buildFaucetPayoutInstructions/u);

  const builderSource = source("lib/debro-direct/faucet/payout-instructions.mts");
  assert.doesNotMatch(builderSource, /sendTransaction|signTransaction|requestAirdrop|process\.env/u);
  assert.equal(DEFAULT_CLAIM_POLICY.globalMaxClaims, 1000, "production cap is unchanged");
});

test("the public route delegates payout preparation to the gated server entry point", () => {
  const route = source("app/api/debro-direct/faucet/claim/route.ts");
  assert.match(route, /executeFaucetRequest/u);
  assert.doesNotMatch(route, /payout-preflight|preflightFaucetPayout|buildFaucetPayoutInstructions|sendTransaction/u);
});
