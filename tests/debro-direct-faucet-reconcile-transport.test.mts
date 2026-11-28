/**
 * End-to-end reconciliation through the real JSON-RPC transport and Kit client.
 *
 * The other payout tests build a Kit client over a synthetic transport, so they
 * never exercise `createFaucetRpcTransport` (bigint rewriting + HTTP envelope).
 * These fixtures serve realistic `getTransaction` bodies over a stubbed fetch to
 * prove the recorded signature is accepted as delivery, and that ambiguous or
 * unavailable transaction metadata is never accepted.
 */

import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { registerHooks } from "node:module";
import test from "node:test";
import {
  address, appendTransactionMessageInstructions, blockhash, compileTransactionMessage,
  createTransactionMessage, getCompiledTransactionMessageCodec, setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
} from "@solana/kit";
import { findAssociatedTokenPda } from "@solana-program/token";
import { base58Encode } from "../lib/debro-direct/address.mts";
import { DIRECT_DEVNET_GENESIS_HASH } from "../lib/debro-direct/config.mts";
import { resolve as resolveServerOnly } from "./fixtures/server-only-loader.mjs";

const fixtureKey = generateKeyPairSync("ed25519");
const distributor = base58Encode(Buffer.from(fixtureKey.publicKey.export({ format: "jwk" }).x!, "base64url"));
const recipient = base58Encode(new Uint8Array(32).fill(22));
const recentBlockhash = base58Encode(new Uint8Array(32).fill(66));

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
const { FAUCET_DECIMALS, FAUCET_SOL_LAMPORTS, FAUCET_TOKENS, FAUCET_TOKEN_PROGRAM } =
  await import("../lib/debro-direct/faucet/amounts.mts");
const { createFaucetRpc } = await import("../lib/debro-direct/faucet/rpc-transport.mts");
const { buildFaucetPayoutInstructions } = await import("../lib/debro-direct/faucet/payout-instructions.mts");
const { reconcileFaucetPayoutAttemptDetailed } = await import("../lib/debro-direct/faucet/payout-transaction.mts");
type ReconcileInput = Parameters<typeof reconcileFaucetPayoutAttemptDetailed>[0];
type Attempt = ReconcileInput["attempt"];
const messageCodec = getCompiledTransactionMessageCodec();
const rent = 2_039_280;
const fee = 5_000;

interface Body {
  readonly jsonrpc: "2.0";
  readonly id: string;
  readonly result?: unknown;
  readonly error?: { readonly code: number; readonly message: string };
}

/** A canonical, correctly signed payout whose recipient ATAs both already exist. */
async function attemptWith(tokenProgram: ReturnType<typeof address>) {
  const transfers = await Promise.all(FAUCET_TOKENS.map(async (token) => {
    const [source] = await findAssociatedTokenPda({ owner: address(distributor), tokenProgram, mint: address(token.mint) });
    const [destination] = await findAssociatedTokenPda({ owner: address(recipient), tokenProgram, mint: address(token.mint) });
    return { token, source, destination };
  }));
  const payout = await buildFaucetPayoutInstructions({
    distributor, recipient, tokenProgram: FAUCET_TOKEN_PROGRAM,
    sourceAccounts: transfers.map(({ token }) => ({
      mint: token.mint, address: base58Encode(new Uint8Array(32).fill(9)),
      owner: distributor, balance: token.perClaimAtoms, exists: true,
    })),
    // First claim for this wallet: both recipient ATAs are allocated by the payout.
    recipientAccounts: transfers.map(({ token }) => ({
      mint: token.mint, address: null, exists: false,
    })),
  });
  // Rebuild with the real source ATAs so the canonical message matches a real payout.
  const realPayout = await buildFaucetPayoutInstructions({
    distributor, recipient, tokenProgram: FAUCET_TOKEN_PROGRAM,
    sourceAccounts: transfers.map(({ token, source }) => ({
      mint: token.mint, address: source, owner: distributor, balance: token.perClaimAtoms, exists: true,
    })),
    recipientAccounts: transfers.map(({ token }) => ({
      mint: token.mint, address: null, exists: false,
    })),
  });
  assert.deepEqual(payout.transfers.map((t) => t.mint), realPayout.transfers.map((t) => t.mint));
  const message = compileTransactionMessage(appendTransactionMessageInstructions(
    realPayout.instructions,
    setTransactionMessageLifetimeUsingBlockhash(
      { blockhash: blockhash(recentBlockhash), lastValidBlockHeight: BigInt(250) },
      setTransactionMessageFeePayer(address(distributor), createTransactionMessage({ version: "legacy" })),
    ),
  ));
  const bytes = Buffer.from(messageCodec.encode(message));
  const signature = sign(null, bytes, fixtureKey.privateKey);
  const attempt: Attempt = {
    signature: base58Encode(signature),
    messageHash: createHash("sha256").update(bytes).digest("hex"),
    blockhash: recentBlockhash,
    lastValidBlockHeight: "250",
  };
  return { attempt, wire: Buffer.concat([Buffer.of(1), signature, bytes]), message, transfers };
}

function metaFor(
  message: { staticAccounts: readonly string[] },
  transfers: readonly { token: { mint: string; perClaimAtoms: bigint }; source: string; destination: string }[],
  overrides: { readonly loadedAddresses?: unknown } = {},
) {
  const recipientIndex = message.staticAccounts.indexOf(address(recipient));
  const preBalances: number[] = message.staticAccounts.map(
    (_, index) => index === 0 ? 5_000_000_000 : index === recipientIndex ? 0 : 1,
  );
  const postBalances = [...preBalances];
  const preTokenBalances: Record<string, unknown>[] = [];
  const postTokenBalances: Record<string, unknown>[] = [];
  let ataRent = 0;
  for (const { token, source, destination } of transfers) {
    const row = (account: string, owner: string, atoms: bigint) => ({
      accountIndex: message.staticAccounts.indexOf(address(account)),
      mint: token.mint, owner, programId: FAUCET_TOKEN_PROGRAM,
      // Real RPC sends `amount` as a string and `uiAmount` as a float.
      uiTokenAmount: { amount: String(atoms), decimals: FAUCET_DECIMALS, uiAmount: Number(atoms) / 1e6, uiAmountString: atoms.toString() },
    });
    preTokenBalances.push(row(source, distributor, token.perClaimAtoms * BigInt(2)));
    postTokenBalances.push(row(source, distributor, token.perClaimAtoms));
    const index = message.staticAccounts.indexOf(address(destination));
    preBalances[index] = 0;
    postBalances[index] = rent;
    ataRent += rent;
    postTokenBalances.push(row(destination, recipient, token.perClaimAtoms));
  }
  postBalances[0] = preBalances[0]! - fee - Number(FAUCET_SOL_LAMPORTS) - ataRent;
  postBalances[recipientIndex] = preBalances[recipientIndex]! + Number(FAUCET_SOL_LAMPORTS);
  return {
    err: null, fee, preBalances, postBalances, preTokenBalances, postTokenBalances,
    loadedAddresses: { readonly: [], writable: [] }, logMessages: [], innerInstructions: [],
    rewards: [], computeUnitsConsumed: 4000,
    ...overrides,
  };
}

/** Serve JSON-RPC over a stubbed global fetch so the real transport code runs. */
function serve(routes: Record<string, () => Body | Error>) {
  const calls: { method: string; params: readonly unknown[] }[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (_url: unknown, init: { body?: unknown } | undefined) => {
    const payload = JSON.parse(String(init?.body)) as { id: string; method: string; params: readonly unknown[] };
    calls.push({ method: payload.method, params: payload.params });
    const route = routes[payload.method] ?? (() => {
      throw new Error(`Unexpected fixture RPC method: ${payload.method}`);
    });
    let body: unknown;
    try {
      body = route();
    } catch (error) {
      body = { jsonrpc: "2.0", id: payload.id, error: { code: 429, message: String(error) } };
    }
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof globalThis.fetch;
  return {
    calls,
    restore() { globalThis.fetch = original; },
  };
}

function envelope(method: string, result: unknown, id = "1"): Body {
  return { jsonrpc: "2.0", id, result };
}

function rpc() {
  return createFaucetRpc("https://fixture.invalid");
}

/** Capture and silence the structured diagnostic lines. */
async function quiet<T>(run: () => Promise<T>): Promise<T> {
  const original = console.warn;
  console.warn = () => {};
  try { return await run(); } finally { console.warn = original; }
}

test("a realistic finalized payout body reconciles as delivered through the real transport", async () => {
  const { attempt, wire, message, transfers } = await attemptWith(address(FAUCET_TOKEN_PROGRAM));
  const server = serve({
    getGenesisHash: () => envelope("getGenesisHash", DIRECT_DEVNET_GENESIS_HASH),
    getTransaction: () => envelope("getTransaction", {
      slot: 11, blockTime: 1_800_000_000, version: "legacy",
      transaction: [wire.toString("base64"), "base64"],
      meta: metaFor(message, transfers),
    }),
  });
  try {
    const result = await quiet(() => reconcileFaucetPayoutAttemptDetailed({ rpc: rpc(), recipient, attempt }));
    assert.deepEqual(result, { verdict: "delivered", diagnostic: null });
    assert.deepEqual(server.calls.map((call) => call.method), ["getGenesisHash", "getTransaction"]);
  } finally {
    server.restore();
  }
});

test("a payout that received the exact amounts is not confirmed from wallet balances alone", async () => {
  const { attempt } = await attemptWith(address(FAUCET_TOKEN_PROGRAM));
  const server = serve({
    getGenesisHash: () => envelope("getGenesisHash", DIRECT_DEVNET_GENESIS_HASH),
    // The cluster knows the signature but the transaction body is not retrievable.
    getTransaction: () => envelope("getTransaction", null),
    getSignatureStatuses: () => envelope("getSignatureStatuses", {
      context: { slot: 11 },
      value: [{ slot: 11, confirmations: null, err: null, confirmationStatus: "finalized" }],
    }),
  });
  try {
    const result = await quiet(() => reconcileFaucetPayoutAttemptDetailed({ rpc: rpc(), recipient, attempt }));
    assert.deepEqual(result, { verdict: "uncertain", diagnostic: "unknown-outcome" });
  } finally {
    server.restore();
  }
});

test("an RPC slot-skip error for finalized metadata is not treated as delivery", async () => {
  const { attempt } = await attemptWith(address(FAUCET_TOKEN_PROGRAM));
  const server = serve({
    getGenesisHash: () => envelope("getGenesisHash", DIRECT_DEVNET_GENESIS_HASH),
    getTransaction: () => ({
      jsonrpc: "2.0", id: "1",
      error: { code: -32009, message: "Slot 11 was skipped, or missing in long-term storage" },
    }),
  });
  try {
    const result = await quiet(() => reconcileFaucetPayoutAttemptDetailed({ rpc: rpc(), recipient, attempt }));
    assert.notEqual(result.verdict, "delivered");
  } finally {
    server.restore();
  }
});

test("providers that return loadedAddresses:null for a legacy payout are not a false negative", async () => {
  const { attempt, wire, message, transfers } = await attemptWith(address(FAUCET_TOKEN_PROGRAM));
  for (const loadedAddresses of [null, undefined, { readonly: [], writable: [] }]) {
    const server = serve({
      getGenesisHash: () => envelope("getGenesisHash", DIRECT_DEVNET_GENESIS_HASH),
      getTransaction: () => envelope("getTransaction", {
        slot: 11, blockTime: 1_800_000_000, version: "legacy",
        transaction: [wire.toString("base64"), "base64"],
        meta: metaFor(message, transfers, { loadedAddresses }),
      }),
    });
    try {
      const result = await quiet(() => reconcileFaucetPayoutAttemptDetailed({ rpc: rpc(), recipient, attempt }));
      assert.equal(result.verdict, "delivered",
        `legacy payouts must confirm regardless of empty lookup-table encoding: ${JSON.stringify(loadedAddresses)}`);
    } finally {
      server.restore();
    }
  }
});

test("a lookup table with real addresses still rejects the payout", async () => {
  const { attempt, wire, message, transfers } = await attemptWith(address(FAUCET_TOKEN_PROGRAM));
  const server = serve({
    getGenesisHash: () => envelope("getGenesisHash", DIRECT_DEVNET_GENESIS_HASH),
    getTransaction: () => envelope("getTransaction", {
      slot: 11, blockTime: 1_800_000_000, version: "legacy",
      transaction: [wire.toString("base64"), "base64"],
      // A legacy message can never carry address lookup entries.
      meta: metaFor(message, transfers, { loadedAddresses: { readonly: [], writable: [recipient] } }),
    }),
  });
  try {
    const result = await quiet(() => reconcileFaucetPayoutAttemptDetailed({ rpc: rpc(), recipient, attempt }));
    assert.equal(result.verdict, "uncertain");
  } finally {
    server.restore();
  }
});
