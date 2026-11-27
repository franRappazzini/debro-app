/**
 * Offline checks for the isolated Dev3 Devnet keypair signer. Every key here is
 * synthetic; no Owner key, RPC call, transaction broadcast or fund movement is
 * involved. The pinned distributor is replaced only in this test process so the
 * real instruction builder and pipeline can run against a synthetic wallet.
 */

import assert from "node:assert/strict";
import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import { createSolanaRpcFromTransport, type RpcTransport } from "@debro-direct/solana-kit";
import { SYSTEM_PROGRAM_ADDRESS } from "@solana-program/system";
import { findAssociatedTokenPda } from "@solana-program/token";
import { address, getCompiledTransactionMessageCodec } from "@solana/kit";
import { base58Decode, base58Encode } from "../lib/debro-direct/address.mts";
import { DIRECT_DEVNET_GENESIS_HASH } from "../lib/debro-direct/config.mts";
import { resolve as resolveServerOnly } from "./fixtures/server-only-loader.mjs";

interface KeyPair {
  readonly privateKey: KeyObject;
  readonly publicKey: KeyObject;
}

const fixtureKey = generateKeyPairSync("ed25519");
const otherKey = generateKeyPairSync("ed25519");
const distributor = base58Encode(Buffer.from(fixtureKey.publicKey.export({ format: "jwk" }).x!, "base64url"));
const otherDistributor = base58Encode(Buffer.from(otherKey.publicKey.export({ format: "jwk" }).x!, "base64url"));
const recipient = base58Encode(new Uint8Array(32).fill(33));
const recentBlockhash = base58Encode(new Uint8Array(32).fill(66));

/** Solana CLI keypair JSON (64 bytes) encoded exactly as the Vercel secret is. */
function keypairB64(pair: KeyPair): string {
  const seed = pair.privateKey.export({ format: "der", type: "pkcs8" }).subarray(-32);
  const publicKey = Buffer.from(pair.publicKey.export({ format: "jwk" }).x!, "base64url");
  return Buffer.from(JSON.stringify([...seed, ...publicKey])).toString("base64");
}
const validKeypairB64 = keypairB64(fixtureKey);
const otherKeypairB64 = keypairB64(otherKey);

const amountsModule = new URL("../lib/debro-direct/faucet/amounts.mts", import.meta.url).href;
registerHooks({
  resolve: resolveServerOnly,
  load(url, context, nextLoad) {
    const loaded = nextLoad(url, context);
    if (url !== amountsModule) return loaded;
    const source = String(loaded.source);
    const pin = /export const FAUCET_DISTRIBUTOR_ADDRESS = "[1-9A-HJ-NP-Za-km-z]+";/u;
    assert.match(source, pin);
    return {
      ...loaded,
      source: source.replace(pin, `export const FAUCET_DISTRIBUTOR_ADDRESS = "${distributor}";`),
    };
  },
});

const {
  atomsToDisplay, FAUCET_DECIMALS, FAUCET_SOL_LAMPORTS, FAUCET_TOKENS,
  FAUCET_TOKEN_PROGRAM, FORBIDDEN_MINT_AUTHORITY,
} = await import("../lib/debro-direct/faucet/amounts.mts");
const { compileValidatedFaucetMessage, FaucetSigningValidationError, verifyDistributorEd25519Signature } =
  await import("../lib/debro-direct/faucet/privy-request-validation.mts");
const {
  createDevnetKeypairFaucetSigner, decodeDevnetKeypair, getDevnetKeypairSigner,
  readDevnetKeypairSignerConfig, DEVNET_KEYPAIR_ENV_NAME,
} = await import("../lib/debro-direct/faucet/devnet-keypair-signer.mts");
const { getFaucetPayoutSigner } = await import("../lib/debro-direct/faucet/server-config.mts");
const { prepareFaucetPayoutAttempt } = await import("../lib/debro-direct/faucet/payout-transaction.mts");

type Request = import("../lib/debro-direct/faucet/payout-transaction.mts").FaucetPayoutSigningRequest;
type Attempt = import("../lib/debro-direct/faucet/payout-transaction.mts").PreparedFaucetPayoutAttempt;
const messageCodec = getCompiledTransactionMessageCodec();

async function canonicalRequest(overrides: Partial<Request> = {}): Promise<Request> {
  const base = {
    genesisHash: DIRECT_DEVNET_GENESIS_HASH,
    distributor, recipient, blockhash: recentBlockhash, lastValidBlockHeight: "250",
    transfers: await Promise.all(FAUCET_TOKENS.map(async (token) => {
      const tokenProgram = address(FAUCET_TOKEN_PROGRAM);
      const [source] = await findAssociatedTokenPda({
        owner: address(distributor), tokenProgram, mint: address(token.mint),
      });
      const [destination] = await findAssociatedTokenPda({
        owner: address(recipient), tokenProgram, mint: address(token.mint),
      });
      return {
        symbol: token.symbol, mint: token.mint, source, destination,
        atoms: token.perClaimAtoms.toString(), amount: atomsToDisplay(token.perClaimAtoms),
        decimals: FAUCET_DECIMALS,
      };
    })),
    recipientAtasToCreate: [] as string[],
    solAmount: FAUCET_SOL_LAMPORTS.toString(),
  };
  base.recipientAtasToCreate = [base.transfers[0]!.destination];
  const messageBytes = await compileValidatedFaucetMessage(base as unknown as Request);
  return Object.freeze({ ...base, messageBytes: Uint8Array.from(messageBytes), ...overrides }) as Request;
}

type MutableCompiled = {
  version: string;
  header: { numSignerAccounts: number; numReadonlySignerAccounts: number };
  staticAccounts: string[];
  lifetimeToken: string;
  instructions: { programAddressIndex: number; accountIndices?: number[]; data?: Uint8Array }[];
};

function mutateMessage(bytes: Uint8Array, mutate: (compiled: MutableCompiled) => void): Uint8Array {
  const decoded = messageCodec.decode(bytes) as unknown as MutableCompiled;
  const draft: MutableCompiled = {
    ...decoded,
    header: { ...decoded.header },
    staticAccounts: [...decoded.staticAccounts],
    instructions: decoded.instructions.map((ix) => ({
      ...ix, accountIndices: ix.accountIndices ? [...ix.accountIndices] : undefined,
    })),
  };
  mutate(draft);
  return Uint8Array.from(messageCodec.encode(draft as unknown as Parameters<typeof messageCodec.encode>[0]));
}

async function assertRejects(run: () => Promise<Uint8Array>, code: string): Promise<void> {
  const error = await run().then(() => null, (caught: unknown) => caught);
  assert.ok(error instanceof FaucetSigningValidationError, `expected typed rejection, got ${String(error)}`);
  assert.equal(error.code, code);
}

/** Minimal Devnet RPC fixture: proves the returned signature fits the existing pipeline. */
async function rpcFixture() {
  const calls: { method: string; params: readonly unknown[] }[] = [];
  const state = {
    genesis: DIRECT_DEVNET_GENESIS_HASH, blockhash: recentBlockhash, height: 100,
    valid: true, simulationSlot: 11, simulationErr: null as unknown,
  };
  const account = (data: Uint8Array) => ({
    data: [Buffer.from(data).toString("base64"), "base64"],
    executable: false, lamports: 1, owner: FAUCET_TOKEN_PROGRAM, space: data.length,
  });
  const mintAccount = () => {
    const bytes = Buffer.alloc(82);
    bytes.writeUInt32LE(1, 0);
    Buffer.from(base58Decode(FORBIDDEN_MINT_AUTHORITY)!).copy(bytes, 4);
    bytes.writeBigUInt64LE(BigInt(2_000_000_000), 36);
    bytes[44] = FAUCET_DECIMALS;
    bytes[45] = 1;
    return account(bytes);
  };
  const tokenAccount = (mint: string, owner: string, amount: bigint) => {
    const bytes = Buffer.alloc(165);
    Buffer.from(base58Decode(mint)!).copy(bytes, 0);
    Buffer.from(base58Decode(owner)!).copy(bytes, 32);
    bytes.writeBigUInt64LE(amount, 64);
    bytes[108] = 1;
    return account(bytes);
  };
  const accounts = new Map<string, ReturnType<typeof account>>();
  for (const token of FAUCET_TOKENS) {
    const tokenProgram = address(FAUCET_TOKEN_PROGRAM);
    const [source] = await findAssociatedTokenPda({
      owner: address(distributor), tokenProgram, mint: address(token.mint),
    });
    accounts.set(token.mint, mintAccount());
    accounts.set(source, tokenAccount(token.mint, distributor, token.perClaimAtoms * BigInt(2)));
  }
  const atSlot = (value: unknown, slot = 11) => ({ context: { slot }, value });
  const rpc = createSolanaRpcFromTransport(async <TResponse,>({ payload }: Parameters<RpcTransport>[0]) => {
    const { id, method, params } = payload as { id: string; method: string; params: readonly unknown[] };
    calls.push({ method, params });
    let result: unknown;
    switch (method) {
      case "getGenesisHash": result = state.genesis; break;
      case "getAccountInfo": result = atSlot(accounts.get(String(params[0])) ?? null); break;
      case "getBalance": result = atSlot(1_000_000_000); break;
      case "getMinimumBalanceForRentExemption": result = 2_000_000; break;
      case "getLatestBlockhash": result = atSlot({ blockhash: state.blockhash, lastValidBlockHeight: 250 }, 10); break;
      case "getBlockHeight": result = state.height; break;
      case "isBlockhashValid": result = atSlot(state.valid); break;
      case "simulateTransaction": result = atSlot({ err: state.simulationErr }, state.simulationSlot); break;
      case "sendTransaction": result = base58Encode(new Uint8Array(64)); break;
      default: throw new Error(`Unexpected fixture RPC method: ${method}`);
    }
    return { jsonrpc: "2.0", id, result } as TResponse;
  });
  return { rpc, calls, state };
}

function decodedSigner() {
  const result = decodeDevnetKeypair(validKeypairB64);
  assert.equal(result.ok, true);
  if (!result.ok) throw new Error("expected a valid keypair");
  return result.config.privateKey;
}

async function withEnv(values: Record<string, string | undefined>, run: () => Promise<void>): Promise<void> {
  const names = new Set([DEVNET_KEYPAIR_ENV_NAME, "VERCEL_ENV", "VERCEL_GIT_COMMIT_REF", ...Object.keys(values)]);
  const saved = new Map([...names].map((name) => [name, process.env[name]]));
  try {
    for (const name of names) delete process.env[name];
    for (const [name, value] of Object.entries(values)) {
      if (value !== undefined) process.env[name] = value;
    }
    await run();
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

test("a valid Solana CLI keypair decodes to the pinned distributor without exposing the secret", () => {
  const result = decodeDevnetKeypair(validKeypairB64);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.config.privateKey.type, "private");
  assert.equal(result.config.privateKey.asymmetricKeyType, "ed25519");
  assert.equal(JSON.stringify(result).includes(validKeypairB64), false);
  assert.equal(JSON.stringify(result).includes(distributor), false);
});

test("malformed keypairs and wrong distributor addresses fail closed", () => {
  const otherPublicKey = otherKey.publicKey.export({ format: "jwk" }).x!;
  const seed = fixtureKey.privateKey.export({ format: "der", type: "pkcs8" }).subarray(-32);
  const encode = (values: unknown[]) => Buffer.from(JSON.stringify(values)).toString("base64");
  const cases: [unknown, string][] = [
    [undefined, "keypair-invalid"],
    ["", "keypair-invalid"],
    ["not-base64", "keypair-invalid"],
    [Buffer.from("[]").toString("base64"), "keypair-invalid"],
    [encode([...seed, ...Buffer.from(otherPublicKey, "base64url")]), "keypair-address-mismatch"],
    [otherKeypairB64, "keypair-address-mismatch"],
    [encode([...seed]), "keypair-invalid"],
    [encode([...seed, ...Buffer.from(otherPublicKey, "base64url"), 1]), "keypair-invalid"],
    [encode([...Array.from(seed, (byte) => String(byte)), ...Buffer.from(otherPublicKey, "base64url")]),
      "keypair-invalid"],
    [encode([...Array.from(seed, (byte) => byte + 0.5), ...Buffer.from(otherPublicKey, "base64url")]),
      "keypair-invalid"],
    [encode([256, ...Array.from(seed.subarray(1)), ...Buffer.from(otherPublicKey, "base64url")]), "keypair-invalid"],
    [` ${validKeypairB64}`, "keypair-invalid"],
    [validKeypairB64.repeat(20), "keypair-invalid"],
    [{ encoded: validKeypairB64 }, "keypair-invalid"],
  ];
  for (const [index, [value, reason]] of cases.entries()) {
    assert.deepEqual(decodeDevnetKeypair(value), { ok: false, reason }, `case ${index}: ${String(value).slice(0, 32)}`);
  }
});

test("a keypair with a tampered public half cannot claim the pinned distributor", () => {
  const values = JSON.parse(Buffer.from(validKeypairB64, "base64").toString("utf8")) as number[];
  values[32] = (values[32]! + 1) % 256;
  const tampered = Buffer.from(JSON.stringify(values)).toString("base64");
  assert.deepEqual(decodeDevnetKeypair(tampered), { ok: false, reason: "keypair-address-mismatch" });
});

test("valid signing returns only the exact 64-byte distributor Ed25519 signature", async () => {
  const signer = createDevnetKeypairFaucetSigner(decodedSigner());
  const request = await canonicalRequest();
  const signature = await signer.signFaucetPayout(request);
  assert.ok(signature instanceof Uint8Array);
  assert.equal(signature.length, 64);
  assert.deepEqual(signature, Uint8Array.from(sign(null, request.messageBytes, fixtureKey.privateKey)));
  assert.equal(verifyDistributorEd25519Signature(request.messageBytes, signature, distributor), true);
  assert.equal(JSON.stringify(signature).includes(distributor), false);
});

test("wrong distributor and modified messages are rejected before signing", async () => {
  const signer = createDevnetKeypairFaucetSigner(decodedSigner());
  const canonical = await canonicalRequest();

  await assertRejects(
    () => signer.signFaucetPayout({ ...canonical, distributor: otherDistributor }), "invalid-distributor",
  );
  const alteredBytes = mutateMessage(canonical.messageBytes, (draft) => {
    draft.instructions[0]!.data = Uint8Array.from([...(draft.instructions[0]!.data ?? []), 0]);
  });
  await assertRejects(() => signer.signFaucetPayout({ ...canonical, messageBytes: alteredBytes }), "invalid-transaction");
  await assertRejects(
    () => signer.signFaucetPayout({ ...canonical,
      transfers: canonical.transfers.map((transfer, index) => index === 0
        ? { ...transfer, atoms: "3000000" } : transfer) }), "invalid-transaction",
  );
  await assertRejects(() => signer.signFaucetPayout({ ...canonical, recipient: otherDistributor }), "invalid-transaction");
  await assertRejects(() => signer.signFaucetPayout({ ...canonical, solAmount: "50000001" }), "invalid-transaction");
  await assertRejects(() => signer.signFaucetPayout({ ...canonical, solAmount: "49999999" }), "invalid-transaction");
  await assertRejects(() => signer.signFaucetPayout({ ...canonical, solAmount: undefined as never }), "invalid-transaction");
  await assertRejects(() => signer.signFaucetPayout({ ...canonical, blockhash: otherDistributor }), "invalid-transaction");
  await assertRejects(() => signer.signFaucetPayout({ ...canonical, genesisHash: "wrong-network" }), "incorrect-network");
  await assertRejects(() => signer.signFaucetPayout({ ...canonical, lastValidBlockHeight: "0" }), "invalid-lifetime");
});

test("a tampered SOL amount, discriminator or destination in the compiled message is rejected", async () => {
  const signer = createDevnetKeypairFaucetSigner(decodedSigner());
  const canonical = await canonicalRequest();
  const decoded = messageCodec.decode(canonical.messageBytes) as unknown as MutableCompiled;
  const last = decoded.instructions.length - 1;
  assert.equal(decoded.staticAccounts[decoded.instructions[last]!.programAddressIndex], SYSTEM_PROGRAM_ADDRESS);
  // TransferSol data is [discriminator(1), u64 amount(8)]: the amount lives in
  // bytes 4–11, not in the discriminator bytes.
  const transferData = Uint8Array.from(decoded.instructions[last]!.data ?? []);
  assert.equal(transferData.length, 12);
  assert.equal(transferData[0], 2, "canonical transfer discriminator");
  assert.deepEqual([...transferData.subarray(4)], Array.from({ length: 8 }, (_, index) =>
    Number((FAUCET_SOL_LAMPORTS >> BigInt(8 * index)) & BigInt(0xff))));

  const tamperedAmount = mutateMessage(canonical.messageBytes, (draft) => {
    const data = Uint8Array.from(draft.instructions[last]!.data ?? []);
    data[4]! ^= 1;
    draft.instructions[last]!.data = data;
  });
  await assertRejects(
    () => signer.signFaucetPayout({ ...canonical, messageBytes: tamperedAmount }), "invalid-transaction",
  );

  const tamperedDiscriminator = mutateMessage(canonical.messageBytes, (draft) => {
    const data = Uint8Array.from(draft.instructions[last]!.data ?? []);
    data[0]! ^= 1;
    draft.instructions[last]!.data = data;
  });
  await assertRejects(
    () => signer.signFaucetPayout({ ...canonical, messageBytes: tamperedDiscriminator }), "invalid-transaction",
  );

  const tamperedDestination = mutateMessage(canonical.messageBytes, (draft) => {
    const accounts = draft.instructions[last]!.accountIndices!;
    accounts[1] = accounts[1] === 1 ? 2 : 1;
  });
  await assertRejects(
    () => signer.signFaucetPayout({ ...canonical, messageBytes: tamperedDestination }), "invalid-transaction",
  );
});

test("a signing failure is typed and cannot produce a partial signature", async () => {
  const signer = createDevnetKeypairFaucetSigner(fixtureKey.publicKey);
  const request = await canonicalRequest();
  await assertRejects(() => signer.signFaucetPayout(request), "signing-failed");
});

test("the existing payout pipeline accepts the signature and prepares an attempt", async () => {
  const { rpc, calls } = await rpcFixture();
  const result = await prepareFaucetPayoutAttempt({
    rpc, recipient, signer: createDevnetKeypairFaucetSigner(decodedSigner()),
  });
  assert.equal(result.status, "prepared", JSON.stringify(result));
  if (result.status !== "prepared") return;
  const attempt = result.attempt as Attempt;
  assert.match(attempt.signature, /^[1-9A-HJ-NP-Za-km-z]{64,88}$/u);
  assert.match(attempt.messageHash, /^[0-9a-f]{64}$/u);
  assert.equal(calls.some((call) => call.method === "sendTransaction"), false);
});

test("the signer exists only in dev3 Preview with a valid secret", async () => {
  const preview = {
    VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_REF: "dev3",
    [DEVNET_KEYPAIR_ENV_NAME]: validKeypairB64,
  };
  await withEnv(preview, async () => {
    assert.notEqual(getDevnetKeypairSigner(), null);
    assert.notEqual(getFaucetPayoutSigner(), null);
  });
  const blocked: Record<string, string | undefined>[] = [
    {},
    { VERCEL_ENV: "development", VERCEL_GIT_COMMIT_REF: "dev3", [DEVNET_KEYPAIR_ENV_NAME]: validKeypairB64 },
    { VERCEL_ENV: "production", VERCEL_GIT_COMMIT_REF: "dev3", [DEVNET_KEYPAIR_ENV_NAME]: validKeypairB64 },
    { VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_REF: "development", [DEVNET_KEYPAIR_ENV_NAME]: validKeypairB64 },
    { VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_REF: "main", [DEVNET_KEYPAIR_ENV_NAME]: validKeypairB64 },
    { VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_REF: undefined, [DEVNET_KEYPAIR_ENV_NAME]: validKeypairB64 },
    { VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_REF: "dev3" },
    { ...preview, [DEVNET_KEYPAIR_ENV_NAME]: otherKeypairB64 },
    { ...preview, [DEVNET_KEYPAIR_ENV_NAME]: "not-a-keypair" },
  ];
  for (const env of blocked) {
    await withEnv(env, async () => {
      const reason = env.VERCEL_ENV !== "preview" || env.VERCEL_GIT_COMMIT_REF !== "dev3"
        ? "environment-invalid"
        : env[DEVNET_KEYPAIR_ENV_NAME] === undefined ? "keypair-missing"
        : env[DEVNET_KEYPAIR_ENV_NAME] === otherKeypairB64 ? "keypair-address-mismatch"
        : "keypair-invalid";
      assert.deepEqual(readDevnetKeypairSignerConfig(env), { ok: false, reason });
      assert.equal(getDevnetKeypairSigner(), null);
      assert.equal(getFaucetPayoutSigner(), null);
    });
  }
});

test("the signer module is server-only and the Privy signer path is removed", () => {
  const root = new URL("../lib/debro-direct/faucet/", import.meta.url);
  const source = readFileSync(new URL("devnet-keypair-signer.mts", root), "utf8");
  assert.match(source, /import "server-only";/u);
  for (const pattern of [/NEXT_PUBLIC_/u, /console\./u, /@privy-io/u, /fetch\(/u, /sendTransaction/u,
    /signAndSendTransaction/u, /DEBRO_DIRECT_FAUCET_PRIVY_/u, /api\.mainnet/u]) {
    assert.doesNotMatch(source, pattern);
  }
  for (const name of ["privy-signer.mts", "privy-signer-config.mts", "privy-policy.mts"]) {
    assert.equal(existsSync(new URL(name, root)), false, name);
  }
  assert.equal(existsSync(new URL("../scripts/export-dev3-faucet-privy-policy.mjs", import.meta.url)), false);
  assert.equal(existsSync(new URL("../docs/debro-direct/privy-signer.md", import.meta.url)), false);
});
