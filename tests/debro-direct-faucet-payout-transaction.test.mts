import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { registerHooks } from "node:module";
import test from "node:test";
import {
  createSolanaRpcFromTransport, SolanaError,
  SOLANA_ERROR__JSON_RPC__SERVER_ERROR_MIN_CONTEXT_SLOT_NOT_REACHED,
  SOLANA_ERROR__JSON_RPC__SERVER_ERROR_SEND_TRANSACTION_PREFLIGHT_FAILURE,
  SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR,
  SOLANA_ERROR__TRANSACTION_ERROR__BLOCKHASH_NOT_FOUND,
  SOLANA_ERROR__TRANSACTION_ERROR__UNKNOWN,
  type RpcTransport,
} from "@debro-direct/solana-kit";
import {
  getTransferSolInstructionDataDecoder, SYSTEM_PROGRAM_ADDRESS, TRANSFER_SOL_DISCRIMINATOR,
} from "@solana-program/system";
import {
  ASSOCIATED_TOKEN_PROGRAM_ADDRESS, findAssociatedTokenPda, getTransferCheckedInstructionDataDecoder,
} from "@solana-program/token";
import {
  address, appendTransactionMessageInstructions, blockhash, compileTransactionMessage,
  createTransactionMessage, getCompiledTransactionMessageCodec, setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash, TRANSACTION_SIZE_LIMIT,
} from "@solana/kit";
import { base58Decode, base58Encode } from "../lib/debro-direct/address.mts";
import { DIRECT_DEVNET_GENESIS_HASH } from "../lib/debro-direct/config.mts";
import { resolve as resolveServerOnly } from "./fixtures/server-only-loader.mjs";

const fixtureKey = generateKeyPairSync("ed25519");
const otherKey = generateKeyPairSync("ed25519");
const distributor = base58Encode(Buffer.from(fixtureKey.publicKey.export({ format: "jwk" }).x!, "base64url"));
const recipient = base58Encode(new Uint8Array(32).fill(22));
const recentBlockhash = base58Encode(new Uint8Array(32).fill(66));

// Replace only the pinned public address in this test process. The complete real
// preflight, instruction builder and Ed25519 verifier run against synthetic RPC data.
const amountsModule = new URL("../lib/debro-direct/faucet/amounts.mts", import.meta.url).href;
registerHooks({
  resolve: resolveServerOnly,
  load(url, context, nextLoad) {
    const loaded = nextLoad(url, context);
    if (url !== amountsModule) return loaded;
    const source = String(loaded.source);
    const pin = /export const FAUCET_DISTRIBUTOR_ADDRESS = "[1-9A-HJ-NP-Za-km-z]+";/u;
    assert.match(source, pin);
    return { ...loaded, source: source.replace(pin, `export const FAUCET_DISTRIBUTOR_ADDRESS = "${distributor}";`) };
  },
});
const {
  FAUCET_DECIMALS, FAUCET_SOL_LAMPORTS, FAUCET_TOKENS, FAUCET_TOKEN_PROGRAM, FORBIDDEN_MINT_AUTHORITY,
} = await import("../lib/debro-direct/faucet/amounts.mts");
const {
  prepareFaucetPayoutAttempt, submitFaucetPayoutAttempt, submitFaucetPayoutAttemptDetailed,
  reconcileFaucetPayoutAttempt, reconcileFaucetPayoutAttemptDetailed,
} = await import("../lib/debro-direct/faucet/payout-transaction.mts");
const { buildFaucetPayoutInstructions } = await import("../lib/debro-direct/faucet/payout-instructions.mts");
type Attempt = import("../lib/debro-direct/faucet/payout-transaction.mts").PreparedFaucetPayoutAttempt;
type SigningRequest = import("../lib/debro-direct/faucet/payout-transaction.mts").FaucetPayoutSigningRequest;
const messageCodec = getCompiledTransactionMessageCodec();

function account(data: Uint8Array) {
  return {
    data: [Buffer.from(data).toString("base64"), "base64"],
    executable: false, lamports: 1, owner: FAUCET_TOKEN_PROGRAM, space: data.length,
  };
}

function mintAccount() {
  const bytes = Buffer.alloc(82);
  bytes.writeUInt32LE(1, 0);
  Buffer.from(base58Decode(FORBIDDEN_MINT_AUTHORITY)!).copy(bytes, 4);
  bytes.writeBigUInt64LE(BigInt(2_000_000_000), 36);
  bytes[44] = FAUCET_DECIMALS;
  bytes[45] = 1;
  return account(bytes);
}

function tokenAccount(mint: string, owner: string, amount: bigint) {
  const bytes = Buffer.alloc(165);
  Buffer.from(base58Decode(mint)!).copy(bytes, 0);
  Buffer.from(base58Decode(owner)!).copy(bytes, 32);
  bytes.writeBigUInt64LE(amount, 64);
  bytes[108] = 1;
  return account(bytes);
}

async function fixture(missing: readonly string[] = ["dSTOCK", "dUSDC"]) {
  const accounts = new Map<string, ReturnType<typeof account>>();
  for (const token of FAUCET_TOKENS) {
    const tokenProgram = address(FAUCET_TOKEN_PROGRAM);
    const mint = address(token.mint);
    const [source] = await findAssociatedTokenPda({ owner: address(distributor), tokenProgram, mint });
    const [destination] = await findAssociatedTokenPda({ owner: address(recipient), tokenProgram, mint });
    accounts.set(token.mint, mintAccount());
    accounts.set(source, tokenAccount(token.mint, distributor, token.perClaimAtoms * BigInt(2)));
    if (!missing.includes(token.symbol)) accounts.set(destination, tokenAccount(token.mint, recipient, BigInt(11)));
  }

  const calls: { method: string; params: readonly unknown[] }[] = [];
  const rpcState = {
    genesis: DIRECT_DEVNET_GENESIS_HASH,
    blockhash: recentBlockhash,
    height: 100,
    finalizedHeight: undefined as number | undefined,
    valid: true,
    finalizedValid: undefined as boolean | undefined,
    simulationSlot: 11,
    simulationErr: null as unknown,
    transaction: null as unknown,
    statuses: [null] as unknown,
    statusResponse: undefined as unknown,
    sendResponse: undefined as string | undefined,
    sendError: undefined as Error | undefined,
    timeout: undefined as string | undefined,
    errors: {} as Record<string, unknown>,
  };
  const atSlot = (value: unknown, slot = 11) => ({ context: { slot }, value });
  // Kit omits `commitment` when it equals the RPC's finalized default.
  const isConfirmed = (config: unknown) => typeof config === "object" && config !== null &&
    (config as { commitment?: unknown }).commitment === "confirmed";
  const rpc = createSolanaRpcFromTransport(async <TResponse,>({ payload }: Parameters<RpcTransport>[0]) => {
    const { id, method, params } = payload as { id: string; method: string; params: readonly unknown[] };
    calls.push({ method, params });
    if (rpcState.timeout === method) throw new DOMException("RPC deadline", "TimeoutError");
    if (Object.hasOwn(rpcState.errors, method)) throw rpcState.errors[method];
    let result: unknown;
    switch (method) {
      case "getGenesisHash": result = rpcState.genesis; break;
      case "getAccountInfo": result = atSlot(accounts.get(String(params[0])) ?? null); break;
      case "getBalance": result = atSlot(1_000_000_000); break;
      case "getMinimumBalanceForRentExemption": result = 2_000_000; break;
      case "getLatestBlockhash":
        result = atSlot({ blockhash: rpcState.blockhash, lastValidBlockHeight: 250 }, 10);
        break;
      case "getBlockHeight":
        result = isConfirmed(params[0]) ? rpcState.height : (rpcState.finalizedHeight ?? rpcState.height);
        break;
      case "isBlockhashValid":
        result = atSlot(isConfirmed(params[1])
          ? rpcState.valid : (rpcState.finalizedValid ?? rpcState.valid));
        break;
      case "simulateTransaction": result = atSlot({ err: rpcState.simulationErr }, rpcState.simulationSlot); break;
      case "sendTransaction":
        if (rpcState.sendError) throw rpcState.sendError;
        result = rpcState.sendResponse ?? base58Encode(Buffer.from(String(params[0]), "base64").subarray(1, 65));
        break;
      case "getTransaction": result = rpcState.transaction; break;
      case "getSignatureStatuses": result = rpcState.statusResponse ?? atSlot(rpcState.statuses); break;
      default: throw new Error(`Unexpected fixture RPC method: ${method}`);
    }
    return { jsonrpc: "2.0", id, result } as TResponse;
  });
  const signingRequests: SigningRequest[] = [];
  const rpcCallsBeforeSigning: number[] = [];
  const prepare = (approve = (request: SigningRequest): Uint8Array => sign(null, request.messageBytes, fixtureKey.privateKey)) =>
    prepareFaucetPayoutAttempt({
      rpc, recipient,
      signer: { async signFaucetPayout(request) {
        rpcCallsBeforeSigning.push(calls.length);
        signingRequests.push(request);
        return approve(request);
      } },
    });
  async function prepared() {
    const result = await prepare();
    assert.equal(result.status, "prepared", JSON.stringify(result));
    return result.attempt;
  }
  return { rpc, rpcState, calls, prepare, prepared, signingRequests, rpcCallsBeforeSigning };
}

function identity({ signature, messageHash, blockhash, lastValidBlockHeight }: Attempt) {
  return { signature, messageHash, blockhash, lastValidBlockHeight };
}

/** Capture only our structured lines; unrelated warnings are ignored. */
async function captureDiagnostics<T>(run: () => Promise<T>) {
  const original = console.warn;
  const lines: Record<string, unknown>[] = [];
  console.warn = (...args: unknown[]) => {
    try {
      const parsed = JSON.parse(args.map(String).join(" ")) as Record<string, unknown>;
      if (parsed.event === "debro_direct_faucet_payout_diagnostic") lines.push(parsed);
    } catch { /* not one of our structured lines */ }
  };
  try {
    return { value: await run(), lines };
  } finally {
    console.warn = original;
  }
}

function inspect(attempt: Attempt) {
  return messageCodec.decode(attempt.signedBytes.subarray(65));
}

interface FinalizedFixture {
  readonly transaction: [string, string];
  version: string;
  readonly slot: number;
  readonly blockTime: null;
  readonly meta: {
    err: unknown;
    status?: unknown;
    fee?: number;
    preBalances: number[];
    postBalances: number[];
    preTokenBalances: {
      accountIndex: number; mint: string; owner: string; programId: string;
      uiTokenAmount: { amount: string; decimals: number; uiAmount: null };
    }[];
    postTokenBalances: {
      accountIndex: number; mint: string; owner: string; programId: string;
      uiTokenAmount: { amount: string; decimals: number; uiAmount: null };
    }[];
  };
}

function finalizedFixture(
  attempt: Attempt, request: SigningRequest, newlyCreated: readonly string[],
  prefunded: readonly string[] = [], includeSol = true,
): FinalizedFixture {
  const message = inspect(attempt);
  const recipientIndex = message.staticAccounts.indexOf(address(recipient));
  const preBalances: number[] = message.staticAccounts.map((_, index) =>
    index === 0 ? 1_000_000_000 : index === recipientIndex ? 0 : 1);
  const postBalances: number[] = [...preBalances];
  const preTokenBalances = [];
  const postTokenBalances = [];
  let ataRent = 0;
  for (const transfer of request.transfers) {
    const makeRow = (account: string, owner: string, atoms: bigint) => ({
      accountIndex: message.staticAccounts.indexOf(address(account)),
      mint: transfer.mint, owner, programId: FAUCET_TOKEN_PROGRAM,
      uiTokenAmount: { amount: String(atoms), decimals: FAUCET_DECIMALS, uiAmount: null },
    });
    const atoms = BigInt(transfer.atoms);
    preTokenBalances.push(makeRow(transfer.source, distributor, atoms * BigInt(2)));
    postTokenBalances.push(makeRow(transfer.source, distributor, atoms));
    if (newlyCreated.includes(transfer.destination)) {
      const index = message.staticAccounts.indexOf(address(transfer.destination));
      preBalances[index] = prefunded.includes(transfer.destination) ? 1 : 0;
      // Idempotent creation tops up an already-funded PDA to the rent-exempt minimum.
      postBalances[index] = 2_000_000;
      ataRent += postBalances[index]! - preBalances[index]!;
    } else {
      preTokenBalances.push(makeRow(transfer.destination, recipient, BigInt(11)));
    }
    const before = newlyCreated.includes(transfer.destination) ? BigInt(0) : BigInt(11);
    postTokenBalances.push(makeRow(transfer.destination, recipient, before + atoms));
  }
  const fee = 5_000;
  postBalances[0] = preBalances[0]! - fee - (includeSol ? Number(FAUCET_SOL_LAMPORTS) : 0) - ataRent;
  if (includeSol) postBalances[recipientIndex] = preBalances[recipientIndex]! + Number(FAUCET_SOL_LAMPORTS);
  return {
    transaction: [Buffer.from(attempt.signedBytes).toString("base64"), "base64"] as [string, string],
    version: "legacy", slot: 11, blockTime: null,
    meta: {
      err: null, status: { Ok: null }, fee,
      preBalances, postBalances, preTokenBalances, postTokenBalances,
    },
  };
}

/** A failed transaction: only the payer's fee changed and no token or SOL effect survived. */
function failedFixture(attempt: Attempt, request: SigningRequest, error: unknown) {
  const transaction = finalizedFixture(attempt, request, []);
  const message = inspect(attempt);
  const destinations = new Set(request.transfers.map(
    (transfer) => message.staticAccounts.indexOf(address(transfer.destination)),
  ));
  transaction.meta.preTokenBalances = transaction.meta.preTokenBalances.filter(
    (row) => !destinations.has(row.accountIndex),
  );
  transaction.meta.postTokenBalances = transaction.meta.preTokenBalances.map((row) => ({
    ...row, uiTokenAmount: { ...row.uiTokenAmount },
  }));
  const rolledBack = transaction.meta.preBalances.map((before) => before);
  rolledBack[0] = rolledBack[0]! - (transaction.meta.fee ?? 0);
  transaction.meta.postBalances = rolledBack;
  transaction.meta.err = error;
  transaction.meta.status = { Err: error };
  return transaction;
}

/** A journal entry created before the fixed SOL leg existed, with a token-only wire. */
async function historicalAttempt(): Promise<Attempt & { readonly transfers: SigningRequest["transfers"] }> {
  const tokenProgram = address(FAUCET_TOKEN_PROGRAM);
  const transfers = await Promise.all(FAUCET_TOKENS.map(async (token) => {
    const [source] = await findAssociatedTokenPda({
      owner: address(distributor), tokenProgram, mint: address(token.mint),
    });
    const [destination] = await findAssociatedTokenPda({
      owner: address(recipient), tokenProgram, mint: address(token.mint),
    });
    return {
      symbol: token.symbol, mint: token.mint, source, destination,
      atoms: token.perClaimAtoms.toString(), amount: token.perClaimAtoms.toString(),
      decimals: FAUCET_DECIMALS,
    };
  }));
  const payout = await buildFaucetPayoutInstructions({
    distributor, recipient, tokenProgram,
    sourceAccounts: FAUCET_TOKENS.map((token, index) => ({
      mint: token.mint, address: transfers[index]!.source, owner: distributor,
      balance: token.perClaimAtoms, exists: true,
    })),
    recipientAccounts: transfers.map((transfer) => ({
      mint: transfer.mint, address: transfer.destination, exists: true,
    })),
  });
  const lifetime = { blockhash: blockhash(recentBlockhash), lastValidBlockHeight: BigInt(250) };
  const message = compileTransactionMessage(appendTransactionMessageInstructions(
    payout.instructions.slice(0, -1),
    setTransactionMessageLifetimeUsingBlockhash(lifetime,
      setTransactionMessageFeePayer(address(distributor), createTransactionMessage({ version: "legacy" }))),
  ));
  const bytes = Buffer.from(messageCodec.encode(message));
  const signature = sign(null, bytes, fixtureKey.privateKey);
  return {
    signature: base58Encode(signature),
    messageHash: createHash("sha256").update(bytes).digest("hex"),
    blockhash: recentBlockhash,
    lastValidBlockHeight: "250",
    signedBytes: Uint8Array.from(Buffer.concat([Buffer.of(1), signature, bytes])),
    transfers,
  };
}

test("simulates the exact legacy payout with a zero signature before requesting signing", async () => {
  const { prepared, signingRequests, calls, rpcCallsBeforeSigning } = await fixture(["dUSDC"]);
  const attempt = await prepared();
  const request = signingRequests[0]!;
  const message = inspect(attempt);
  assert.equal(message.version, "legacy");
  assert.equal(message.staticAccounts[0], distributor);
  assert.equal(message.header.numSignerAccounts, 1);
  assert.equal(message.header.numReadonlySignerAccounts, 0);
  assert.equal(message.lifetimeToken, recentBlockhash);
  assert.equal(attempt.signedBytes[0], 1);
  assert.ok(attempt.signedBytes.length <= TRANSACTION_SIZE_LIMIT);
  assert.equal(attempt.lastValidBlockHeight, "250");
  assert.equal(attempt.signature, base58Encode(attempt.signedBytes.subarray(1, 65)));
  assert.equal(attempt.messageHash, createHash("sha256").update(request.messageBytes).digest("hex"));
  assert.deepEqual(attempt.signedBytes.subarray(65), request.messageBytes);
  assert.deepEqual({ ...attempt }, identity(attempt), "journal fields exclude wire bytes");
  assert.deepEqual(
    [request.genesisHash, request.distributor, request.recipient, request.lastValidBlockHeight],
    [DIRECT_DEVNET_GENESIS_HASH, distributor, recipient, "250"],
  );
  assert.deepEqual(message.instructions.map((ix) => message.staticAccounts[ix.programAddressIndex]),
    [ASSOCIATED_TOKEN_PROGRAM_ADDRESS, FAUCET_TOKEN_PROGRAM, FAUCET_TOKEN_PROGRAM, SYSTEM_PROGRAM_ADDRESS]);
  assert.deepEqual(message.instructions.slice(1, 3).map((ix) => getTransferCheckedInstructionDataDecoder().decode(ix.data!)),
    FAUCET_TOKENS.map(({ perClaimAtoms }) => ({ discriminator: 12, amount: perClaimAtoms, decimals: FAUCET_DECIMALS })));
  const native = message.instructions[3]!;
  assert.deepEqual(native.accountIndices?.map((index) => message.staticAccounts[index]), [distributor, recipient]);
  assert.deepEqual(getTransferSolInstructionDataDecoder().decode(native.data!), {
    discriminator: TRANSFER_SOL_DISCRIMINATOR, amount: FAUCET_SOL_LAMPORTS,
  });
  assert.equal(request.solAmount, "50000000");
  const simulationIndex = calls.findIndex(({ method }) => method === "simulateTransaction");
  assert.ok(simulationIndex >= 0 && simulationIndex < rpcCallsBeforeSigning[0]!);
  assert.deepEqual(calls[simulationIndex]!.params, [
    Buffer.concat([Buffer.of(1), Buffer.alloc(64), request.messageBytes]).toString("base64"),
    { encoding: "base64", commitment: "confirmed", minContextSlot: BigInt(10), sigVerify: false, replaceRecentBlockhash: false },
  ]);
  assert.equal(calls.some(({ method }) => method === "sendTransaction"), false);
});

test("wrong cluster, expired hash and stale simulation fail closed", async () => {
  const f = await fixture();
  f.rpcState.genesis = "other-cluster";
  assert.deepEqual(await f.prepare(), { status: "unavailable", reason: "incorrect-network" });
  f.rpcState.genesis = DIRECT_DEVNET_GENESIS_HASH;
  f.rpcState.height = 251;
  assert.deepEqual(await f.prepare(), { status: "unavailable", reason: "invalid-lifetime" });
  f.rpcState.height = 100;
  f.rpcState.valid = false;
  assert.deepEqual(await f.prepare(), { status: "unavailable", reason: "invalid-lifetime" });
  assert.equal(f.signingRequests.length, 0);
  f.rpcState.valid = true;
  f.rpcState.simulationSlot = 9;
  assert.deepEqual(await f.prepare(), { status: "unavailable", reason: "simulation-failed" });
  f.rpcState.simulationSlot = 11;
  f.rpcState.simulationErr = { InstructionError: [0, { Custom: 1 }] };
  assert.deepEqual(await f.prepare(), { status: "unavailable", reason: "simulation-failed" });
  assert.equal(f.signingRequests.length, 0);
});

test("only the pinned distributor signature over the original message is accepted", async () => {
  const { prepare, calls } = await fixture();
  for (const approve of [
    () => new Uint8Array(63),
    (request: SigningRequest) => sign(null, request.messageBytes, otherKey.privateKey),
    (request: SigningRequest) => {
      request.messageBytes[0] ^= 1;
      return sign(null, request.messageBytes, fixtureKey.privateKey);
    },
  ]) {
    assert.deepEqual(await prepare(approve), { status: "unavailable", reason: "signing-failed" });
  }
  assert.equal(calls.some(({ method }) => method === "sendTransaction"), false);
});

test("the signed wire first reaches RPC through the journal winner's single submission", async () => {
  const { prepared, calls } = await fixture();
  const attempt = await prepared();
  const leakedCopy = attempt.signedBytes;
  leakedCopy.fill(0);
  const signedWire = Buffer.from(attempt.signedBytes).toString("base64");
  assert.equal(calls.some(({ params }) => params.includes(signedWire)), false);
  assert.equal(await submitFaucetPayoutAttempt({ ...attempt, signedBytes: leakedCopy }, identity(attempt)), "uncertain");
  const outcomes = await Promise.all([
    submitFaucetPayoutAttempt(attempt, identity(attempt)), submitFaucetPayoutAttempt(attempt, identity(attempt)),
  ]);
  assert.deepEqual(outcomes, ["submitted", "uncertain"]);
  const sends = calls.filter(({ method }) => method === "sendTransaction");
  assert.equal(sends.length, 1);
  assert.deepEqual(sends[0]!.params, [
    signedWire,
    { encoding: "base64", maxRetries: BigInt(0), skipPreflight: false, preflightCommitment: "confirmed" },
  ]);
  const simulated = Buffer.from(String(calls.find(({ method }) => method === "simulateTransaction")!.params[0]), "base64");
  assert.deepEqual(simulated.subarray(1, 65), Buffer.alloc(64));
  assert.deepEqual(simulated.subarray(65), Buffer.from(attempt.signedBytes.subarray(65)));
});

test("journal mismatch, fresh height checks and ambiguous RPC outcomes never allow a second send", async () => {
  const { prepared, rpcState, calls } = await fixture();
  const unjournaled = await prepared();
  assert.equal(await submitFaucetPayoutAttempt(unjournaled, { ...identity(unjournaled), lastValidBlockHeight: "300" }),
    "uncertain");
  assert.equal(await submitFaucetPayoutAttempt(unjournaled, identity(unjournaled)), "uncertain");
  const expired = await prepared();
  rpcState.height = 250;
  assert.equal(await submitFaucetPayoutAttempt(expired, identity(expired)), "uncertain");
  rpcState.height = 100;
  const switched = await prepared();
  rpcState.genesis = "different-cluster";
  assert.equal(await submitFaucetPayoutAttempt(switched, identity(switched)), "uncertain");
  rpcState.genesis = DIRECT_DEVNET_GENESIS_HASH;
  assert.equal(calls.filter(({ method }) => method === "sendTransaction").length, 0);

  const attempt = await prepared();
  rpcState.timeout = "sendTransaction";
  assert.equal(await submitFaucetPayoutAttempt(attempt, identity(attempt)), "uncertain");
  rpcState.timeout = undefined;
  assert.equal(await submitFaucetPayoutAttempt(attempt, identity(attempt)), "uncertain");
  assert.equal(calls.filter(({ method }) => method === "sendTransaction").length, 1);

  const mismatchedResponse = await prepared();
  rpcState.sendResponse = base58Encode(new Uint8Array(64).fill(99));
  assert.equal(await submitFaucetPayoutAttempt(mismatchedResponse, identity(mismatchedResponse)), "uncertain");
  assert.equal(await submitFaucetPayoutAttempt(mismatchedResponse, identity(mismatchedResponse)), "uncertain");
  assert.equal(calls.filter(({ method }) => method === "sendTransaction").length, 2);
});

test("finalized settlement uses transaction-local amounts and handles an ATA created between preflight and landing", async () => {
  const { rpc, prepared, signingRequests, rpcState, calls } = await fixture();
  const attempt = await prepared();
  const request = signingRequests[0]!;
  rpcState.transaction = finalizedFixture(attempt, request, request.recipientAtasToCreate.slice(0, 1));
  // Reconciliation still succeeds after expiry and is indifferent to wallet balances.
  rpcState.height = 500;
  const offset = calls.length;
  assert.equal(await reconcileFaucetPayoutAttempt({ rpc, recipient, attempt: identity(attempt) }), "delivered");
  assert.deepEqual(calls.slice(offset).map(({ method }) => method), ["getGenesisHash", "getTransaction"]);
  // Kit omits the explicit commitment when it equals the RPC's finalized default.
  assert.deepEqual(calls.at(-1)!.params, [
    attempt.signature, { encoding: "base64", maxSupportedTransactionVersion: 1 },
  ]);
});

test("finalized settlement accepts the exact allocation of a prefunded recipient ATA", async () => {
  const { rpc, prepared, signingRequests, rpcState } = await fixture(["dUSDC"]);
  const attempt = await prepared();
  const request = signingRequests[0]!;
  rpcState.transaction = finalizedFixture(
    attempt, request, request.recipientAtasToCreate, request.recipientAtasToCreate,
  );
  assert.equal(await reconcileFaucetPayoutAttempt({ rpc, recipient, attempt: identity(attempt) }), "delivered");
});

test("finalized payout evidence rejects missing, duplicate, spoofed or inexact token rows and mismatched identity", async () => {
  const { rpc, prepared, signingRequests, rpcState } = await fixture(["dUSDC"]);
  const attempt = await prepared();
  const request = signingRequests[0]!;
  const record = identity(attempt);
  const reconcile = () => reconcileFaucetPayoutAttempt({ rpc, recipient, attempt: record });
  for (const corrupt of [
    (tx: ReturnType<typeof finalizedFixture>) => tx.meta.preTokenBalances.splice(1, 1),
    (tx: ReturnType<typeof finalizedFixture>) => tx.meta.postTokenBalances.pop(),
    (tx: ReturnType<typeof finalizedFixture>) => tx.meta.postTokenBalances.push(tx.meta.postTokenBalances[0]!),
    (tx: ReturnType<typeof finalizedFixture>) => { tx.meta.postTokenBalances[0]!.owner = recipient; },
    (tx: ReturnType<typeof finalizedFixture>) => { tx.meta.postTokenBalances[0]!.uiTokenAmount.amount = "1"; },
    (tx: ReturnType<typeof finalizedFixture>) => { tx.meta.postTokenBalances[1]!.uiTokenAmount.amount = "20.5"; },
    (tx: ReturnType<typeof finalizedFixture>) => { tx.meta.postTokenBalances[2]!.programId = recipient; },
    (tx: ReturnType<typeof finalizedFixture>) => { tx.meta.postTokenBalances[3]!.mint = recipient; },
    (tx: ReturnType<typeof finalizedFixture>) => {
      // A prefunded ATA must not lose lamports during idempotent allocation.
      const index = tx.meta.postTokenBalances[3]!.accountIndex;
      tx.meta.preBalances[index] = 5;
      tx.meta.postBalances[index] = 4;
    },
    (tx: ReturnType<typeof finalizedFixture>) => { tx.transaction[0] += "A"; },
    (tx: ReturnType<typeof finalizedFixture>) => { tx.version = "0"; },
  ]) {
    const transaction = finalizedFixture(attempt, request, request.recipientAtasToCreate);
    corrupt(transaction);
    rpcState.transaction = transaction;
    assert.equal(await reconcile(), "uncertain");
  }
  rpcState.transaction = finalizedFixture(attempt, request, request.recipientAtasToCreate);
  assert.equal(await reconcileFaucetPayoutAttempt({
    rpc, recipient, attempt: { ...record, messageHash: "0".repeat(64) },
  }), "uncertain");
  assert.equal(await reconcileFaucetPayoutAttempt({
    rpc, recipient: base58Encode(new Uint8Array(32).fill(23)), attempt: record,
  }), "uncertain");

  // Even matching journal fields and a valid signature over an altered amount are insufficient.
  const message = inspect(attempt);
  const last = message.instructions.length - 1;
  const altered = Uint8Array.from(message.instructions[last]!.data!);
  altered[1] ^= 1;
  const instructions = [...message.instructions];
  instructions[last] = { ...instructions[last]!, data: altered };
  const bytes = Buffer.from(messageCodec.encode({ ...message, instructions }));
  const signature = sign(null, bytes, fixtureKey.privateKey);
  (rpcState.transaction as ReturnType<typeof finalizedFixture>).transaction[0] =
    Buffer.concat([Buffer.of(1), signature, bytes]).toString("base64");
  assert.equal(await reconcileFaucetPayoutAttempt({
    rpc, recipient,
    attempt: { ...record, signature: base58Encode(signature), messageHash: createHash("sha256").update(bytes).digest("hex") },
  }), "uncertain");
});

test("only exact finalized transaction evidence can prove failure; status alone stays uncertain", async () => {
  const { rpc, prepared, signingRequests, rpcState, calls } = await fixture();
  const attempt = await prepared();
  const request = signingRequests[0]!;
  const record = identity(attempt);
  const reconcile = () => reconcileFaucetPayoutAttempt({ rpc, recipient, attempt: record });
  const instructionError = { InstructionError: [0, { Custom: 1 }] };

  // A cluster status with an error is not a finalized transaction. It is read
  // only to gate the expiry-based recovery and can never finalize by itself.
  rpcState.statuses = [{ confirmationStatus: "finalized", err: instructionError, slot: 11, confirmations: null }];
  assert.equal(await reconcile(), "uncertain");
  assert.equal(calls.some(({ method }) => method === "getSignatureStatuses"), true);
  rpcState.timeout = "getTransaction";
  assert.equal(await reconcile(), "uncertain");
  rpcState.timeout = undefined;
  assert.equal(await reconcile(), "uncertain");

  // A recognized error is terminal only with authoritative rollback evidence.
  rpcState.transaction = failedFixture(attempt, request, instructionError);
  assert.equal(await reconcile(), "failed");
  for (const corrupt of [
    (tx: ReturnType<typeof finalizedFixture>) => { delete tx.meta.fee; },
    (tx: ReturnType<typeof finalizedFixture>) => { tx.meta.postBalances[0] += 1; },
    (tx: ReturnType<typeof finalizedFixture>) => { tx.meta.preTokenBalances.splice(1, 1); },
    (tx: ReturnType<typeof finalizedFixture>) => { delete tx.meta.err; },
    (tx: ReturnType<typeof finalizedFixture>) => { tx.meta.status = { Ok: null }; },
  ]) {
    const transaction = failedFixture(attempt, request, instructionError);
    corrupt(transaction);
    rpcState.transaction = transaction;
    assert.equal(await reconcile(), "uncertain");
  }

  // Only structurally valid, recognized on-chain errors are terminal.
  const malformed: unknown[] = [
    { InstructionError: [0, { Custom: "invalid" }] },
    { InstructionError: [0, { Custom: -1 }] },
    { InstructionError: [0, { Custom: 4_294_967_296 }] },
    { InstructionError: [0, "Custom"] },
    { InstructionError: [0, { InvalidArgument: null }] },
    { InstructionError: [0, "BogusError"] },
    { InstructionError: [-1, { Custom: 1 }] },
    { InstructionError: [99, { Custom: 1 }] },
    { InstructionError: [0.5, { Custom: 1 }] },
    { InstructionError: [0] },
    { InstructionError: [0, { Custom: 1 }, 2] },
    { InstructionError: "InvalidArgument" },
    { DuplicateInstruction: 99 },
    { DuplicateInstruction: "0" },
    { InsufficientFundsForRent: { account_index: 99 } },
    { InsufficientFundsForRent: { account_index: -1 } },
    { ProgramExecutionTemporarilyRestricted: { account_index: 99 } },
    { err: "BlockhashNotFound" },
    "BlockhashNotFound", "AlreadyProcessed", "InstructionError",
    { InvalidArgument: null, extra: 1 }, 42, null,
  ];
  for (const error of malformed) {
    rpcState.transaction = failedFixture(attempt, request, error);
    assert.equal(await reconcile(), "uncertain", JSON.stringify(error));
  }

  for (const error of [
    { InstructionError: [0, { Custom: 0 }] },
    { InstructionError: [0, "InvalidArgument"] },
    { DuplicateInstruction: 0 },
    { InsufficientFundsForRent: { account_index: 0 } },
    { ProgramExecutionTemporarilyRestricted: { account_index: 0 } },
    "InvalidAccountIndex",
  ]) {
    rpcState.transaction = failedFixture(attempt, request, error);
    assert.equal(await reconcile(), "failed", JSON.stringify(error));
  }

  const wrongWire = failedFixture(attempt, request, instructionError);
  wrongWire.transaction[0] = "wrong transaction";
  rpcState.transaction = wrongWire;
  assert.equal(await reconcile(), "uncertain");
});

test("first-send timeout is diagnosed safely and never rebroadcast", async () => {
  const { prepared, rpcState, calls } = await fixture();
  const attempt = await prepared();
  rpcState.timeout = "sendTransaction";
  const { value, lines } = await captureDiagnostics(() =>
    submitFaucetPayoutAttemptDetailed(attempt, identity(attempt)));
  assert.deepEqual(value, { outcome: "uncertain", diagnostic: "rpc-timeout" });
  assert.equal(calls.filter(({ method }) => method === "sendTransaction").length, 1);
  rpcState.timeout = undefined;
  assert.deepEqual(await submitFaucetPayoutAttemptDetailed(attempt, identity(attempt)),
    { outcome: "uncertain", diagnostic: "unknown-outcome" });
  assert.equal(calls.filter(({ method }) => method === "sendTransaction").length, 1, "no rebroadcast");

  assert.equal(lines.length, 1);
  const line = lines[0]!;
  assert.deepEqual(Object.keys(line).sort(), [
    "blockhash", "code", "event", "hint", "lastValidBlockHeight", "observedBlockHeight", "rpcErrorCode", "signature", "stage",
  ].sort());
  assert.equal(line.event, "debro_direct_faucet_payout_diagnostic");
  assert.equal(line.stage, "submit");
  assert.equal(line.code, "rpc-timeout");
  assert.equal(line.signature, attempt.signature);
  assert.equal(line.blockhash, attempt.blockhash);
  assert.doesNotMatch(JSON.stringify(line), new RegExp(`${recipient}|messageHash|signedBytes|privateKey|userId|walletAddress`, "u"));
});

test("an expired blockhash at send is diagnosed and never broadcast", async () => {
  const { prepared, rpcState, calls } = await fixture();
  const attempt = await prepared();
  rpcState.height = 251;
  rpcState.valid = false;
  const { value, lines } = await captureDiagnostics(() =>
    submitFaucetPayoutAttemptDetailed(attempt, identity(attempt)));
  assert.deepEqual(value, { outcome: "uncertain", diagnostic: "blockhash-expired" });
  assert.equal(calls.filter(({ method }) => method === "sendTransaction").length, 0);
  assert.equal(lines[0]!.code, "blockhash-expired");
  assert.equal(lines[0]!.observedBlockHeight, "251");
});

test("RPC preflight, blockhash and generic send rejections are distinguished", async () => {
  const solanaFailure = (code: number) => new SolanaError(code as never, {} as never);
  const preflight = await fixture();
  const preflightAttempt = await preflight.prepared();
  preflight.rpcState.sendError = solanaFailure(SOLANA_ERROR__JSON_RPC__SERVER_ERROR_SEND_TRANSACTION_PREFLIGHT_FAILURE);
  const { value: preflightResult, lines: preflightLines } = await captureDiagnostics(() =>
    submitFaucetPayoutAttemptDetailed(preflightAttempt, identity(preflightAttempt)));
  assert.deepEqual(preflightResult, { outcome: "uncertain", diagnostic: "preflight-rejected" });
  assert.equal(preflightLines[0]!.code, "preflight-rejected");

  const expired = await fixture();
  const expiredAttempt = await expired.prepared();
  expired.rpcState.sendError = solanaFailure(SOLANA_ERROR__TRANSACTION_ERROR__BLOCKHASH_NOT_FOUND);
  assert.deepEqual(await submitFaucetPayoutAttemptDetailed(expiredAttempt, identity(expiredAttempt)),
    { outcome: "uncertain", diagnostic: "blockhash-expired" });

  const rejected = await fixture();
  const rejectedAttempt = await rejected.prepared();
  rejected.rpcState.sendError = solanaFailure(SOLANA_ERROR__TRANSACTION_ERROR__UNKNOWN);
  assert.deepEqual(await submitFaucetPayoutAttemptDetailed(rejectedAttempt, identity(rejectedAttempt)),
    { outcome: "uncertain", diagnostic: "send-rejected" });
});

test("unknown signature with provable blockhash expiry is a safe failed recovery", async () => {
  const f = await fixture();
  const attempt = await f.prepared();
  const record = identity(attempt);
  const reconcile = () => reconcileFaucetPayoutAttemptDetailed({ rpc: f.rpc, recipient, attempt: record });

  const live = await captureDiagnostics(reconcile);
  assert.deepEqual(live.value, { verdict: "uncertain", diagnostic: "signature-unknown" });
  assert.equal(live.lines[0]!.code, "signature-unknown");

  f.rpcState.statuses = [{
    confirmationStatus: "finalized", err: { InstructionError: [0, { Custom: 1 }] }, slot: 11, confirmations: null,
  }];
  assert.deepEqual(await reconcile(), { verdict: "uncertain", diagnostic: "unknown-outcome" });

  f.rpcState.statuses = [null];
  f.rpcState.height = 251;
  f.rpcState.valid = false;
  const expired = await captureDiagnostics(reconcile);
  assert.deepEqual(expired.value, { verdict: "failed", diagnostic: "blockhash-expired" });
  assert.equal(expired.lines[0]!.stage, "reconcile");
  assert.equal(expired.lines[0]!.observedBlockHeight, "251");
});

test("reconcile RPC timeout stays uncertain with a timeout diagnostic", async () => {
  const f = await fixture();
  const attempt = await f.prepared();
  f.rpcState.timeout = "getTransaction";
  const { value, lines } = await captureDiagnostics(() =>
    reconcileFaucetPayoutAttemptDetailed({ rpc: f.rpc, recipient, attempt: identity(attempt) }));
  assert.deepEqual(value, { verdict: "uncertain", diagnostic: "rpc-timeout" });
  assert.equal(lines[0]!.code, "rpc-timeout");
});

test("both missing recipient ATAs are created and verified exactly", async () => {
  const f = await fixture(["dSTOCK", "dUSDC"]);
  const attempt = await f.prepared();
  const request = f.signingRequests[0]!;
  assert.equal(request.recipientAtasToCreate.length, 2);
  f.rpcState.transaction = finalizedFixture(attempt, request, request.recipientAtasToCreate);
  assert.equal(await reconcileFaucetPayoutAttempt({ rpc: f.rpc, recipient, attempt: identity(attempt) }), "delivered");
});

test("zero-SOL recipients with none, one or both ATAs receive both fixed tokens", async () => {
  for (const missing of [["dSTOCK", "dUSDC"], ["dUSDC"], []]) {
    const f = await fixture(missing);
    // The recipient has no SOL: only the distributor is the fee payer and the
    // instruction list creates every missing ATA at the distributor's expense.
    const attempt = await f.prepared();
    const request = f.signingRequests[0]!;
    assert.equal(request.recipientAtasToCreate.length, missing.length);
    const message = inspect(attempt);
    assert.equal(message.staticAccounts[0], distributor);
    assert.equal(message.instructions.filter((ix) => message.staticAccounts[ix.programAddressIndex] ===
      ASSOCIATED_TOKEN_PROGRAM_ADDRESS).length, missing.length);
    f.rpcState.transaction = finalizedFixture(attempt, request, request.recipientAtasToCreate);
    assert.equal(await reconcileFaucetPayoutAttempt({ rpc: f.rpc, recipient, attempt: identity(attempt) }),
      "delivered");
  }
});

test("lastValidBlockHeight is inclusive: equality is not expiry", async () => {
  const f = await fixture();
  const attempt = await f.prepared();
  f.rpcState.statuses = [null];
  f.rpcState.height = 250;
  f.rpcState.finalizedHeight = 250;
  f.rpcState.valid = false;
  f.rpcState.finalizedValid = false;
  assert.deepEqual(await reconcileFaucetPayoutAttemptDetailed({
    rpc: f.rpc, recipient, attempt: identity(attempt),
  }), { verdict: "uncertain", diagnostic: "signature-unknown" });

  // One block past the inclusive boundary is definitive with finalized evidence.
  f.rpcState.finalizedHeight = 251;
  assert.deepEqual(await reconcileFaucetPayoutAttemptDetailed({
    rpc: f.rpc, recipient, attempt: identity(attempt),
  }), { verdict: "failed", diagnostic: "blockhash-expired" });
});

test("recovery uses finalized height, not a confirmed height already past expiry", async () => {
  const f = await fixture();
  const attempt = await f.prepared();
  f.rpcState.statuses = [null];
  f.rpcState.height = 260;
  f.rpcState.valid = false;
  f.rpcState.finalizedHeight = 245;
  f.rpcState.finalizedValid = true;
  assert.deepEqual(await reconcileFaucetPayoutAttemptDetailed({
    rpc: f.rpc, recipient, attempt: identity(attempt),
  }), { verdict: "uncertain", diagnostic: "signature-unknown" });
});

test("valid finalized expiration is decisive even when confirmed evidence disagrees", async () => {
  const f = await fixture();
  const attempt = await f.prepared();
  f.rpcState.statuses = [null];
  f.rpcState.height = 260;
  f.rpcState.valid = true;
  f.rpcState.finalizedHeight = 251;
  f.rpcState.finalizedValid = false;
  const { value, lines } = await captureDiagnostics(() => reconcileFaucetPayoutAttemptDetailed({
    rpc: f.rpc, recipient, attempt: identity(attempt),
  }));
  assert.deepEqual(value, { verdict: "failed", diagnostic: "blockhash-expired" });
  assert.equal(lines[0]!.observedBlockHeight, "251");
});

test("only exactly one explicit null status counts as authoritative absence", async () => {
  const malformed: unknown[] = [[], [null, null], [undefined], [null, "x"], null, "none", { unexpected: true }];
  for (const statuses of malformed) {
    const f = await fixture();
    const attempt = await f.prepared();
    f.rpcState.statuses = statuses;
    f.rpcState.height = 260;
    f.rpcState.finalizedHeight = 251;
    f.rpcState.valid = false;
    f.rpcState.finalizedValid = false;
    assert.deepEqual(await reconcileFaucetPayoutAttemptDetailed({
      rpc: f.rpc, recipient, attempt: identity(attempt),
    }), { verdict: "uncertain", diagnostic: "unknown-outcome" }, JSON.stringify(statuses));
  }

  const missingValue = await fixture();
  const attempt = await missingValue.prepared();
  missingValue.rpcState.statusResponse = { context: { slot: 11 } };
  missingValue.rpcState.finalizedHeight = 251;
  missingValue.rpcState.finalizedValid = false;
  assert.deepEqual(await reconcileFaucetPayoutAttemptDetailed({
    rpc: missingValue.rpc, recipient, attempt: identity(attempt),
  }), { verdict: "uncertain", diagnostic: "unknown-outcome" });
});

test("a rate-limited pre-send check is never reported as a send rejection", async () => {
  const f = await fixture();
  const attempt = await f.prepared();
  f.rpcState.errors.getBlockHeight = new SolanaError(SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR as never, {
    statusCode: 429,
  } as never);
  const { value, lines } = await captureDiagnostics(() =>
    submitFaucetPayoutAttemptDetailed(attempt, identity(attempt)));
  assert.deepEqual(value, { outcome: "uncertain", diagnostic: "rpc-rate-limited" });
  assert.equal(f.calls.filter(({ method }) => method === "sendTransaction").length, 0);
  assert.equal(lines[0]!.stage, "submit");
  assert.equal(lines[0]!.code, "rpc-rate-limited");
  assert.equal(lines[0]!.rpcErrorCode, 429);
  assert.doesNotMatch(JSON.stringify(lines[0]), new RegExp(`${recipient}|messageHash|signedBytes|privateKey`, "u"));
});

test("an unallowlisted Solana error during a pre-send read is a precheck failure, never a send rejection", async () => {
  const f = await fixture();
  const attempt = await f.prepared();
  f.rpcState.errors.isBlockhashValid = new SolanaError(-32005 as never, {} as never);
  const { value, lines } = await captureDiagnostics(() =>
    submitFaucetPayoutAttemptDetailed(attempt, identity(attempt)));
  assert.deepEqual(value, { outcome: "uncertain", diagnostic: "rpc-precheck-failed" });
  assert.equal(f.calls.filter(({ method }) => method === "sendTransaction").length, 0);
  assert.equal(lines[0]!.stage, "submit");
  assert.equal(lines[0]!.code, "rpc-precheck-failed");
});

test("context-slot rejection and unclassified RPC responses get closed diagnostics", async () => {
  const solanaFailure = (code: number) => new SolanaError(code as never, {} as never);

  const slot = await fixture();
  const slotAttempt = await slot.prepared();
  slot.rpcState.sendError = solanaFailure(SOLANA_ERROR__JSON_RPC__SERVER_ERROR_MIN_CONTEXT_SLOT_NOT_REACHED);
  const { value: slotValue, lines: slotLines } = await captureDiagnostics(() =>
    submitFaucetPayoutAttemptDetailed(slotAttempt, identity(slotAttempt)));
  assert.deepEqual(slotValue, { outcome: "uncertain", diagnostic: "context-slot-rejected" });
  assert.equal(slotLines[0]!.rpcErrorCode, -32016);
  assert.equal(slotLines[0]!.signature, slotAttempt.signature);

  const unclassified = await fixture();
  const unclassifiedAttempt = await unclassified.prepared();
  unclassified.rpcState.sendError = new TypeError("Cannot read properties of undefined (reading 'length')");
  const { value, lines } = await captureDiagnostics(() =>
    submitFaucetPayoutAttemptDetailed(unclassifiedAttempt, identity(unclassifiedAttempt)));
  assert.deepEqual(value, { outcome: "uncertain", diagnostic: "rpc-error" });
  assert.equal(lines[0]!.code, "rpc-error");
  assert.equal(lines[0]!.rpcErrorCode, null);
});

test("the finalized native delta is exact: recipient gains 50,000,000 and the distributor pays fee plus payout", async () => {
  const f = await fixture([]);
  const attempt = await f.prepared();
  const request = f.signingRequests[0]!;
  f.rpcState.transaction = finalizedFixture(attempt, request, []);
  const message = inspect(attempt);
  const recipientIndex = message.staticAccounts.indexOf(address(recipient));
  const reconcile = () => reconcileFaucetPayoutAttempt({ rpc: f.rpc, recipient, attempt: identity(attempt) });
  assert.equal(await reconcile(), "delivered");

  for (const corrupt of [
    (tx: ReturnType<typeof finalizedFixture>) => { tx.meta.postBalances[recipientIndex]! += 1; },
    (tx: ReturnType<typeof finalizedFixture>) => { tx.meta.postBalances[recipientIndex]! -= 1; },
    (tx: ReturnType<typeof finalizedFixture>) => { tx.meta.postBalances[0]! += 1; },
    (tx: ReturnType<typeof finalizedFixture>) => { tx.meta.preBalances[2]! += 1; },
  ]) {
    const transaction = finalizedFixture(attempt, request, []);
    corrupt(transaction);
    f.rpcState.transaction = transaction;
    assert.equal(await reconcile(), "uncertain", "no partial or redirected SOL may be confirmed");
  }
});

test("a tampered native amount, discriminator or destination in the finalized wire is rejected", async () => {
  const f = await fixture([]);
  const attempt = await f.prepared();
  const request = f.signingRequests[0]!;
  const message = inspect(attempt);
  const last = message.instructions.length - 1;
  assert.equal(message.staticAccounts[message.instructions[last]!.programAddressIndex], SYSTEM_PROGRAM_ADDRESS);

  const tamper = (mutate: (instructions: typeof message.instructions) => void) => {
    const instructions = message.instructions.map((ix) => ({ ...ix, accountIndices: ix.accountIndices ? [...ix.accountIndices] : undefined }));
    mutate(instructions);
    const bytes = Buffer.from(messageCodec.encode({ ...message, instructions }));
    const signature = sign(null, bytes, fixtureKey.privateKey);
    f.rpcState.transaction = finalizedFixture(attempt, request, []);
    (f.rpcState.transaction as ReturnType<typeof finalizedFixture>).transaction[0] =
      Buffer.concat([Buffer.of(1), signature, bytes]).toString("base64");
    return { ...identity(attempt), signature: base58Encode(signature), messageHash: createHash("sha256").update(bytes).digest("hex") };
  };

  // TransferSol data is [discriminator(1), u64 amount(8)]; mutating byte 4
  // changes the amount, while byte 0 changes the discriminator.
  const wrongAmount = tamper((instructions) => {
    const data = Uint8Array.from(instructions[last]!.data!);
    assert.equal(data.length, 12);
    data[4]! ^= 1;
    instructions[last] = { ...instructions[last]!, data };
  });
  assert.equal(await reconcileFaucetPayoutAttempt({ rpc: f.rpc, recipient, attempt: wrongAmount }), "uncertain");

  const wrongDiscriminator = tamper((instructions) => {
    const data = Uint8Array.from(instructions[last]!.data!);
    data[0]! ^= 1;
    instructions[last] = { ...instructions[last]!, data };
  });
  assert.equal(await reconcileFaucetPayoutAttempt({ rpc: f.rpc, recipient, attempt: wrongDiscriminator }), "uncertain");

  const wrongDestination = tamper((instructions) => {
    const accounts = instructions[last]!.accountIndices!;
    accounts[1] = accounts[1] === 1 ? 2 : 1;
  });
  assert.equal(await reconcileFaucetPayoutAttempt({ rpc: f.rpc, recipient, attempt: wrongDestination }), "uncertain");
});

test("a failed payout shows full rollback: no SOL, tokens or ATA rent survives", async () => {
  const f = await fixture();
  const attempt = await f.prepared();
  const request = f.signingRequests[0]!;
  const transaction = failedFixture(attempt, request, { InstructionError: [0, { Custom: 1 }] });
  f.rpcState.transaction = transaction;
  const message = inspect(attempt);
  const recipientIndex = message.staticAccounts.indexOf(address(recipient));
  assert.equal(transaction.meta.postBalances[recipientIndex], transaction.meta.preBalances[recipientIndex]);
  assert.equal(transaction.meta.preBalances[0]! - transaction.meta.postBalances[0]!, transaction.meta.fee);
  assert.equal(await reconcileFaucetPayoutAttempt({ rpc: f.rpc, recipient, attempt: identity(attempt) }), "failed");
});

test("historical token-only claims reconcile without a SOL leg or any retroactive transfer", async () => {
  const f = await fixture();
  const legacy = await historicalAttempt();
  const request = { transfers: legacy.transfers, recipientAtasToCreate: [] as string[] } as unknown as SigningRequest;
  const message = inspect(legacy);
  assert.equal(message.instructions.some((ix) => message.staticAccounts[ix.programAddressIndex] === SYSTEM_PROGRAM_ADDRESS), false);
  f.rpcState.transaction = finalizedFixture(legacy, request, [], [], false);
  assert.equal(await reconcileFaucetPayoutAttempt({ rpc: f.rpc, recipient, attempt: identity(legacy) }), "delivered");
  // The historical wire has no native transfer, so no SOL delta is expected.
  const decoded = finalizedFixture(legacy, request, [], [], false);
  const recipientIndex = message.staticAccounts.indexOf(address(recipient));
  assert.equal(decoded.meta.postBalances[recipientIndex], decoded.meta.preBalances[recipientIndex]);
});

test("only closed numeric codes are logged, never raw RPC error text", async () => {
  const { classifyFaucetRpcFailureDetailed } = await import("../lib/debro-direct/faucet/payout-diagnostics.mts");
  const captured: Record<string, unknown>[] = [];
  const original = console.warn;
  console.warn = (...args: unknown[]) => {
    try {
      const parsed = JSON.parse(args.map(String).join(" ")) as Record<string, unknown>;
      if (parsed.event === "debro_direct_faucet_payout_diagnostic") captured.push(parsed);
    } catch { /* ignore unrelated warnings */ }
  };
  try {
    const { logFaucetPayoutDiagnostic } = await import("../lib/debro-direct/faucet/payout-diagnostics.mts");
    logFaucetPayoutDiagnostic({
      stage: "submit", code: "rpc-error", rpcErrorCode: 429, signature: "secret-token-value",
      blockhash: recentBlockhash, lastValidBlockHeight: "250", observedBlockHeight: "251",
    });
  } finally {
    console.warn = original;
  }
  assert.equal(captured.length, 1);
  assert.equal(captured[0]!.rpcErrorCode, 429);
  assert.equal(captured[0]!.signature, null, "non-public identifiers never reach the log");
  const { FaucetRpcRateLimitError } = await import("../lib/debro-direct/faucet/payout-diagnostics.mts");
  assert.deepEqual(classifyFaucetRpcFailureDetailed(new FaucetRpcRateLimitError()),
    { code: "rpc-rate-limited", rpcErrorCode: 429 });
});
