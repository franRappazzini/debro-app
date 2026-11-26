import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import { createSolanaRpcFromTransport, type RpcTransport } from "@debro-direct/solana-kit";
import {
  findAssociatedTokenPda, getTransferCheckedInstructionDataDecoder,
} from "@solana-program/token";
import { address, getCompiledTransactionMessageCodec } from "@solana/kit";
import { base58Decode, base58Encode } from "../lib/debro-direct/address.mts";
import { DIRECT_DEVNET_GENESIS_HASH } from "../lib/debro-direct/config.mts";
import { resolve as resolveServerOnly } from "./fixtures/server-only-loader.mjs";
import type { PrivyWalletSnapshot } from "../lib/debro-direct/faucet/privy-signer.mts";

// All keys and wallets here are synthetic. No Privy resource and no real key is
// created, imported, exported or used to sign on chain.
const distributorKey = generateKeyPairSync("ed25519");
const otherKey = generateKeyPairSync("ed25519");
const authorizationKey = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const distributor = base58Encode(Buffer.from(distributorKey.publicKey.export({ format: "jwk" }).x!, "base64url"));
const otherDistributor = base58Encode(Buffer.from(otherKey.publicKey.export({ format: "jwk" }).x!, "base64url"));
const recipient = base58Encode(new Uint8Array(32).fill(33));
const recentBlockhash = base58Encode(new Uint8Array(32).fill(66));
const authorizationPrivateKey = authorizationKey.privateKey.export({ format: "der", type: "pkcs8" }).toString("base64");

// Replace only the pinned public address in this test process; the full real
// preflight, instruction builder and verifier run against synthetic data.
const amountsModule = new URL("../lib/debro-direct/faucet/amounts.mts", import.meta.url).href;
registerHooks({
  resolve: resolveServerOnly,
  load(url, context, nextLoad) {
    const loaded = nextLoad(url, context);
    if (url !== amountsModule) return loaded;
    let source = String(loaded.source);
    const pin = /export const FAUCET_DISTRIBUTOR_ADDRESS = "[1-9A-HJ-NP-Za-km-z]+";/u;
    const approval = /OWNER_APPROVED_PRIVY_DISTRIBUTOR_ADDRESS: string \| null = "[1-9A-HJ-NP-Za-km-z]+";/u;
    assert.match(source, pin);
    assert.match(source, approval);
    source = source.replace(pin, `export const FAUCET_DISTRIBUTOR_ADDRESS = "${distributor}";`)
      .replace(approval, `OWNER_APPROVED_PRIVY_DISTRIBUTOR_ADDRESS: string | null = "${distributor}";`);
    return { ...loaded, source };
  },
});

const { atomsToDisplay, FAUCET_DECIMALS, FAUCET_TOKENS, FAUCET_TOKEN_PROGRAM, FORBIDDEN_MINT_AUTHORITY } =
  await import("../lib/debro-direct/faucet/amounts.mts");
const {
  buildUnsignedFaucetWire, compileValidatedFaucetMessage, extractDistributorSignature,
  FaucetSigningValidationError, verifyDistributorEd25519Signature,
} = await import("../lib/debro-direct/faucet/privy-request-validation.mts");
const { createPrivyFaucetPayoutSigner } = await import("../lib/debro-direct/faucet/privy-signer.mts");
const { buildExpectedPrivyFaucetPolicy, verifyExpectedPrivyPolicy } =
  await import("../lib/debro-direct/faucet/privy-policy.mts");
const { readPrivySignerConfig } = await import("../lib/debro-direct/faucet/privy-signer-config.mts");
const { prepareFaucetPayoutAttempt } = await import("../lib/debro-direct/faucet/payout-transaction.mts");

type Request = import("../lib/debro-direct/faucet/payout-transaction.mts").FaucetPayoutSigningRequest;
type Attempt = import("../lib/debro-direct/faucet/payout-transaction.mts").PreparedFaucetPayoutAttempt;
const messageCodec = getCompiledTransactionMessageCodec();
const expectedPolicy = await buildExpectedPrivyFaucetPolicy();
const validPolicy = () => ({ ...expectedPolicy, id: config.policyId, owner_id: config.ownerKeyQuorumId });
const config = {
  walletId: "w".repeat(24),
  appId: "a".repeat(24),
  appSecret: "server-only-secret",
  authorizationPrivateKey,
  policyId: "p".repeat(24),
  ownerKeyQuorumId: "o".repeat(24),
  signerKeyQuorumId: "s".repeat(24),
  network: "solana:devnet" as const,
  expectedDistributor: distributor,
};

function signedWire(input: { transaction: Uint8Array | string }, key: typeof distributorKey.privateKey) {
  const bytes = Buffer.from(
    typeof input.transaction === "string" ? Buffer.from(input.transaction, "base64") : input.transaction,
  );
  const message = bytes.subarray(65);
  return {
    encoding: "base64",
    signed_transaction: Buffer.concat([Buffer.of(1), sign(null, message, key), message]).toString("base64"),
  };
}

function mockClient(options: {
  wallet?: Record<string, unknown>;
  policy?: unknown;
  signResponse?: (input: { transaction: Uint8Array | string }) => unknown;
  signError?: unknown;
  getError?: unknown;
} = {}) {
  const calls: { method: string; walletId?: string; input?: unknown }[] = [];
  const wallet = {
    address: distributor, chain_type: "solana", owner_id: config.ownerKeyQuorumId,
    policy_ids: [config.policyId],
    additional_signers: [{ signer_id: config.signerKeyQuorumId }],
    exported_at: null, imported_at: null, archived_at: null,
  };
  const client = {
    wallets() {
      return {
        async get() {
          calls.push({ method: "getWallet" });
          if (options.getError) throw options.getError;
          return (options.wallet ?? wallet) as PrivyWalletSnapshot;
        },
        solana() {
          return {
            async signTransaction(walletId: string, input: { transaction: Uint8Array | string }) {
              calls.push({ method: "signTransaction", walletId, input });
              if (options.signError) throw options.signError;
              return (options.signResponse ? options.signResponse(input) : signedWire(input, distributorKey.privateKey)) as
                { encoding: string; signed_transaction: string };
            },
            async signMessage() { throw new Error("signMessage must never be called"); },
            async signAndSendTransaction() { throw new Error("signAndSendTransaction must never be called"); },
          };
        },
      };
    },
    policies() {
      return {
        async get() {
          calls.push({ method: "getPolicy" });
          return options.policy ?? validPolicy();
        },
      };
    },
  };
  return { client, calls };
}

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
  };
  base.recipientAtasToCreate = [base.transfers[0]!.destination];
  const messageBytes = await compileValidatedFaucetMessage(base as unknown as Request);
  return Object.freeze({
    ...base, messageBytes: Uint8Array.from(messageBytes), ...overrides,
  }) as Request;
}

type MutableCompiled = {
  version: string;
  header: { numSignerAccounts: number; numReadonlySignerAccounts: number };
  staticAccounts: string[];
  lifetimeToken: string;
  instructions: { programAddressIndex: number; accountIndices?: number[]; data?: Uint8Array }[];
};

function mutateMessage(bytes: Uint8Array, mutate: (compiled: MutableCompiled) => void) {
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

/** Minimal Devnet RPC fixture for the pipeline-compatibility checks. */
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
      case "getBalance": result = atSlot(10_000_000); break;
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

async function assertRejects(run: () => Promise<Uint8Array>, code?: string) {
  const error = await run().then(() => null, (caught: unknown) => caught);
  assert.ok(error instanceof FaucetSigningValidationError, `expected typed rejection, got ${String(error)}`);
  if (code !== undefined) assert.equal(error.code, code);
  return error;
}

test("valid signing uses signTransaction only and returns the exact 64-byte distributor signature", async () => {
  const { client, calls } = mockClient();
  const signer = createPrivyFaucetPayoutSigner(config, client);
  const request = await canonicalRequest();
  const signature = await signer.signFaucetPayout(request);
  assert.ok(signature instanceof Uint8Array);
  assert.equal(signature.length, 64);
  assert.equal(
    verifyDistributorEd25519Signature(request.messageBytes, signature, distributor), true,
  );
  const signCall = calls.find((call) => call.method === "signTransaction")!;
  assert.equal(signCall.walletId, config.walletId);
  const input = signCall.input as { transaction: Uint8Array; authorization_context: { authorization_private_keys: string[] }; idempotency_key: string; request_expiry: number };
  assert.deepEqual(
    buildUnsignedFaucetWire(request.messageBytes), input.transaction,
  );
  assert.deepEqual(input.authorization_context.authorization_private_keys, [authorizationPrivateKey]);
  assert.match(input.idempotency_key, /^[0-9a-f]{64}$/u);
  assert.ok(input.request_expiry > Date.now());
  assert.deepEqual(calls.map((call) => call.method), ["getWallet", "getPolicy", "signTransaction"]);
  assert.equal(calls.some((call) => call.method === "signMessage" || call.method === "signAndSendTransaction"), false);
  assert.deepEqual(
    extractDistributorSignature(signedWire(input, distributorKey.privateKey), request.messageBytes, distributor),
    signature,
  );
});

test("the returned signature is accepted by the existing payout pipeline", async () => {
  const { client } = mockClient();
  const adapter = createPrivyFaucetPayoutSigner(config, client);
  const { rpc, calls } = await rpcFixture();
  let seen: Request | undefined;
  const result = await prepareFaucetPayoutAttempt({
    rpc, recipient,
    signer: { async signFaucetPayout(request) {
      seen = request;
      return adapter.signFaucetPayout(request);
    } },
  });
  assert.equal(result.status, "prepared", JSON.stringify(result));
  const attempt = result.attempt as Attempt;
  assert.ok(seen);
  assert.equal(attempt.signature.length > 64, true);
  assert.deepEqual(Buffer.from(attempt.signedBytes.subarray(65)), Buffer.from(seen!.messageBytes));
  assert.equal(calls.some((call) => call.method === "sendTransaction"), false);
  const simulate = calls.find((call) => call.method === "simulateTransaction")!;
  const simulated = Buffer.from(String(simulate.params[0]), "base64");
  assert.deepEqual(simulated.subarray(1, 65), Buffer.alloc(64));
});

test("wrong signer, invalid, missing or duplicated signatures fail closed", async () => {
  const request = await canonicalRequest();
  const corruptions: {
    code: string;
    response: (input: { transaction: Uint8Array | string }) => unknown;
  }[] = [
    { code: "invalid-signature", response: (input) => signedWire(input, otherKey.privateKey) },
    { code: "invalid-signature", response: (input) => {
      const wire = Buffer.from(signedWire(input, distributorKey.privateKey).signed_transaction, "base64");
      wire[1] ^= 1;
      return { encoding: "base64", signed_transaction: wire.toString("base64") };
    } },
    { code: "invalid-signature", response: (input) => {
      const wire = Buffer.from(signedWire(input, distributorKey.privateKey).signed_transaction, "base64");
      wire.fill(0, 1, 65);
      return { encoding: "base64", signed_transaction: wire.toString("base64") };
    } },
    { code: "invalid-response", response: (input) => {
      const wire = Buffer.from(signedWire(input, distributorKey.privateKey).signed_transaction, "base64");
      return { encoding: "base64", signed_transaction: Buffer.concat([Buffer.of(2), wire.subarray(1), Buffer.alloc(64)]).toString("base64") };
    } },
    { code: "invalid-response", response: (input) => {
      const wire = Buffer.from(signedWire(input, distributorKey.privateKey).signed_transaction, "base64");
      wire[70] ^= 1;
      return { encoding: "base64", signed_transaction: wire.toString("base64") };
    } },
  ];
  for (const { code, response } of corruptions) {
    const { client } = mockClient({ signResponse: response });
    await assertRejects(() => createPrivyFaucetPayoutSigner(config, client).signFaucetPayout(request), code);
  }
  for (const malformed of [
    { encoding: "base64", signed_transaction: "not base64!!!" },
    { encoding: "base64", signed_transaction: "QQ" },
    { encoding: "base64" },
    { encoding: "hex", signed_transaction: "AA==" },
    { signed_transaction: Buffer.from(request.messageBytes).toString("base64") },
    null,
    "unexpected",
  ]) {
    const { client } = mockClient({ signResponse: () => malformed });
    await assertRejects(() => createPrivyFaucetPayoutSigner(config, client).signFaucetPayout(request), "invalid-response");
  }
});

test("any changed compiled message is rejected before Privy is called", async () => {
  const request = await canonicalRequest();
  const mutations: ((bytes: Uint8Array) => Uint8Array)[] = [
    (bytes) => mutateMessage(bytes, (compiled) => { compiled.lifetimeToken = base58Encode(new Uint8Array(32).fill(77)); }),
    (bytes) => mutateMessage(bytes, (compiled) => { compiled.staticAccounts[0] = address(otherDistributor); }),
    (bytes) => mutateMessage(bytes, (compiled) => { compiled.header.numSignerAccounts = 2; }),
    (bytes) => mutateMessage(bytes, (compiled) => {
      const data = Uint8Array.from(compiled.instructions[1]!.data!);
      data[1] ^= 1;
      compiled.instructions[1]!.data = data;
    }),
    (bytes) => mutateMessage(bytes, (compiled) => {
      compiled.instructions[1]!.accountIndices![1] = 0;
    }),
    (bytes) => mutateMessage(bytes, (compiled) => {
      compiled.instructions[1]!.accountIndices![2] = 0;
    }),
    (bytes) => mutateMessage(bytes, (compiled) => {
      compiled.instructions.push({ ...compiled.instructions[1]! });
    }),
    (bytes) => Uint8Array.from(Buffer.concat([Buffer.of(0), Buffer.alloc(64), Buffer.from(bytes)])),
  ];
  for (const mutate of mutations) {
    const { client, calls } = mockClient();
    const tampered = { ...request, messageBytes: mutate(request.messageBytes) };
    await assertRejects(
      () => createPrivyFaucetPayoutSigner(config, client).signFaucetPayout(tampered),
      "invalid-transaction",
    );
    assert.equal(calls.length, 0);
  }
});

test("changing request metadata or amount/mint/destination substitution is rejected", async () => {
  const request = await canonicalRequest();
  const variants: Partial<Request>[] = [
    { distributor: otherDistributor },
    { recipient: otherDistributor },
    { blockhash: base58Encode(new Uint8Array(32).fill(77)) },
    { genesisHash: "incorrect-network" },
    { lastValidBlockHeight: "0" },
    { recipientAtasToCreate: [] },
    { recipientAtasToCreate: [...request.recipientAtasToCreate, request.transfers[1]!.destination] },
    { transfers: [{ ...request.transfers[0]!, atoms: "1" }, request.transfers[1]!] },
    { transfers: [{ ...request.transfers[0]!, mint: request.transfers[1]!.mint }, request.transfers[1]!] },
    { transfers: [{ ...request.transfers[0]!, destination: recipient }, request.transfers[1]!] },
  ];
  for (const variant of variants) {
    const { client, calls } = mockClient();
    await assertRejects(
      () => createPrivyFaucetPayoutSigner(config, client).signFaucetPayout({ ...request, ...variant }),
      undefined as unknown as string,
    );
    assert.equal(calls.length, 0);
  }
});

test("live wallet, policy and authorization ownership are re-verified on every call", async () => {
  const request = await canonicalRequest();
  const badWallets: Record<string, unknown>[] = [
    { address: otherDistributor }, { chain_type: "ethereum" }, { owner_id: "different-owner" },
    { policy_ids: [] }, { policy_ids: [config.policyId, config.policyId] }, { policy_ids: ["another-policy"] },
    { additional_signers: [] }, { additional_signers: [{ signer_id: "unapproved-signer" }] },
    { additional_signers: [{ signer_id: config.signerKeyQuorumId, override_policy_ids: ["other"] }] },
    { exported_at: 1 }, { imported_at: 1 }, { archived_at: 1 },
  ];
  for (const wallet of badWallets) {
    const { client, calls } = mockClient({ wallet });
    await assertRejects(
      () => createPrivyFaucetPayoutSigner(config, client).signFaucetPayout(request),
      "setup-verification-failed",
    );
    assert.equal(calls.some((call) => call.method === "signTransaction"), false);
  }
  for (const policy of [
    { ...validPolicy(), owner_id: "wrong-owner" },
    { ...validPolicy(), name: "changed-name" },
    { ...validPolicy(), rules: expectedPolicy.rules.slice(0, -1) },
  ]) {
    const { client } = mockClient({ policy });
    await assertRejects(
      () => createPrivyFaucetPayoutSigner(config, client).signFaucetPayout(request),
      "setup-verification-failed",
    );
  }
  const { client } = mockClient({ getError: new Error("revoked") });
  await assertRejects(
    () => createPrivyFaucetPayoutSigner(config, client).signFaucetPayout(request),
    "privy-unavailable",
  );
});

test("policy denial, authorization failure, timeout and service unavailability fail closed", async () => {
  const request = await canonicalRequest();
  const cases: { error: unknown; code: string }[] = [
    { error: Object.assign(new Error("denied"), { name: "PermissionDeniedError", status: 403 }), code: "privy-denied" },
    { error: Object.assign(new Error("policy denied"), { status: 403 }), code: "privy-denied" },
    { error: Object.assign(new Error("unauthorized"), { status: 401 }), code: "setup-verification-failed" },
    { error: Object.assign(new Error("deadline"), { name: "APIConnectionTimeoutError" }), code: "privy-unavailable" },
    { error: Object.assign(new Error("down"), { name: "APIConnectionError" }), code: "privy-unavailable" },
    { error: Object.assign(new Error("oops"), { name: "InternalServerError" }), code: "privy-unavailable" },
  ];
  for (const { error, code } of cases) {
    const { client, calls } = mockClient({ signError: error });
    await assertRejects(() => createPrivyFaucetPayoutSigner(config, client).signFaucetPayout(request), code);
    assert.equal(calls.filter((call) => call.method === "signTransaction").length, 1);
  }
});

test("signing failure cannot produce a payout journal entry or a transaction submission", async () => {
  const { client } = mockClient({ signError: Object.assign(new Error("denied"), { status: 403 }) });
  const adapter = createPrivyFaucetPayoutSigner(config, client);
  const { rpc, calls } = await rpcFixture();
  const result = await prepareFaucetPayoutAttempt({
    rpc, recipient, signer: { signFaucetPayout: (request) => adapter.signFaucetPayout(request) },
  });
  assert.deepEqual(result, { status: "unavailable", reason: "signing-failed" });
  assert.equal(calls.some((call) => call.method === "sendTransaction"), false);
  assert.equal(calls.filter((call) => call.method === "simulateTransaction").length, 1);
});

test("configuration is minimal, server-only and never trusts a wallet id alone", async () => {
  const full = {
    DEBRO_DIRECT_FAUCET_PRIVY_WALLET_ID: config.walletId,
    DEBRO_DIRECT_FAUCET_PRIVY_APP_ID: config.appId,
    DEBRO_DIRECT_FAUCET_PRIVY_APP_SECRET: config.appSecret,
    DEBRO_DIRECT_FAUCET_PRIVY_AUTHORIZATION_PRIVATE_KEY: authorizationPrivateKey,
    DEBRO_DIRECT_FAUCET_PRIVY_POLICY_ID: config.policyId,
    DEBRO_DIRECT_FAUCET_PRIVY_OWNER_KEY_QUORUM_ID: config.ownerKeyQuorumId,
    DEBRO_DIRECT_FAUCET_PRIVY_SIGNER_KEY_QUORUM_ID: config.signerKeyQuorumId,
    DEBRO_DIRECT_FAUCET_PRIVY_NETWORK: "solana:devnet",
  };
  assert.equal(readPrivySignerConfig({}).ok, false);
  assert.deepEqual(readPrivySignerConfig(full).ok, true);
  for (const key of Object.keys(full)) {
    assert.equal(readPrivySignerConfig({ ...full, [key]: undefined }).ok, false, key);
  }
  assert.deepEqual(readPrivySignerConfig({ ...full, DEBRO_DIRECT_FAUCET_PRIVY_NETWORK: "solana:mainnet" }),
    { ok: false, reason: "network-invalid" });
  assert.deepEqual(readPrivySignerConfig({ ...full, DEBRO_DIRECT_FAUCET_PRIVY_AUTHORIZATION_PRIVATE_KEY: "not-a-key" }),
    { ok: false, reason: "authorization-invalid" });
  assert.deepEqual(readPrivySignerConfig({ ...full, DEBRO_DIRECT_FAUCET_PRIVY_WALLET_ID: "short" }),
    { ok: false, reason: "wallet-id-missing" });
  assert.deepEqual(readPrivySignerConfig({ ...full, DEBRO_DIRECT_FAUCET_PRIVY_OWNER_KEY_QUORUM_ID: config.signerKeyQuorumId }),
    { ok: false, reason: "identifier-invalid" });
  const amounts = readFileSync(new URL("../lib/debro-direct/faucet/amounts.mts", import.meta.url), "utf8");
  assert.match(amounts, /OWNER_APPROVED_PRIVY_DISTRIBUTOR_ADDRESS: string \| null = "Cf5pS7DwXu3y5nzZP6LcmuVZA8uUd1Pvi61Fan9oMvwv";/u);
  assert.equal(verifyExpectedPrivyPolicy({ ...expectedPolicy, rules: [] }, config.ownerKeyQuorumId, expectedPolicy), false);
});

test("no alternative signing path, no fallback signer and no live-policy claim", async () => {
  const signerSource = readFileSync(new URL("../lib/debro-direct/faucet/privy-signer.mts", import.meta.url), "utf8");
  const configSource = readFileSync(new URL("../lib/debro-direct/faucet/server-config.mts", import.meta.url), "utf8");
  const docs = readFileSync(new URL("../docs/debro-direct/privy-signer.md", import.meta.url), "utf8");
  assert.doesNotMatch(signerSource, /signAndSendTransaction\s*\(/u);
  assert.doesNotMatch(signerSource, /signMessage\s*\(/u);
  assert.doesNotMatch(signerSource, /signTransactions\s*\(/u);
  assert.doesNotMatch(signerSource, /exportPrivateKey|exportSeedPhrase|generateAuthorizationSignatures/u);
  assert.doesNotMatch(signerSource, /wallets\(\)\.create|policies\(\)\.create/u);
  assert.doesNotMatch(configSource, /return\s+\{[^}]*signFaucetPayout/u);
  assert.match(docs, /Mock and local policy-model tests prove only/u);
  assert.match(docs, /not proof of\s+live provider-policy\s+enforcement/u);
  const transfer = getTransferCheckedInstructionDataDecoder().decode(
    messageCodec.decode((await canonicalRequest()).messageBytes).instructions[1]!.data!,
  );
  assert.equal(transfer.discriminator, 12);
  assert.equal(transfer.decimals, FAUCET_DECIMALS);
  assert.deepEqual(
    [transfer.amount, FAUCET_TOKENS[1]!.perClaimAtoms],
    [FAUCET_TOKENS[0]!.perClaimAtoms, FAUCET_TOKENS[1]!.perClaimAtoms],
  );
  assert.equal(createHash("sha256").update((await canonicalRequest()).messageBytes).digest("hex").length, 64);
  assert.equal(base58Decode(distributor)!.length, 32);
});
