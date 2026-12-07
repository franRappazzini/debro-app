import assert from "node:assert/strict";
import { createHash, createPrivateKey, createPublicKey, sign } from "node:crypto";
import { readFile } from "node:fs/promises";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import postgres from "postgres";
import { createJupiterCoordinator } from "../lib/transactions/jupiter-request-coordinator.mts";
import { postgresJupiterQuota } from "../lib/transactions/jupiter-postgres-quota.mts";
import { createManagedJupiterExecute } from "../lib/transactions/jupiter-adapter.mts";
import { createCanaryInvestment } from "../lib/transactions/canary-investment.mts";
import { assertCanarySchema, openCanaryStorage } from "../lib/transactions/canary-storage.mts";
import { d4aAuthorization, d4aInvestmentPolicy, d4aManagedSaleAuthorization, proposedInvestmentPolicy, withinInvestmentAuthorization, type InvestmentExecutionPolicy, type ParentInvestmentAuthorization } from "../lib/transactions/investment-execution-policy.mts";
import { validatePlanningQuote } from "../lib/transactions/jupiter-contract.mts";
import { reconcileManagedOrder } from "../lib/transactions/jupiter-recovery.mts";
import { verifyRefreshedSimulation, type ApprovalProjectionInput, type RefreshedSimulation } from "../lib/transactions/canary-consent.mts";
import { canonicalDigest, digest } from "../lib/transactions/reconciliation.mts";
import { investmentFailureKind } from "../lib/transactions/investment-plan.mts";
import { signApprovedPrivyTransaction } from "../lib/transactions/privy-signing.mts";
import { test } from "node:test";
import {
  address, createSolanaRpc, getAddressEncoder, getBase58Decoder, getCompiledTransactionMessageEncoder, getProgramDerivedAddress, type Slot,
} from "@solana/kit";
import { ASSOCIATED_TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import { createCanaryReader, canaryAsset, canaryPolicy, primaryCanaryDiagnostic, readCanaryConfiguration } from "../lib/transactions/mainnet-canary.mts";
import { handleCanaryPlan } from "../lib/transactions/canary-plan-http.mts";
import { handleCanaryReview } from "../lib/transactions/canary-review-http.mts";
import { CanaryReviewFailure, canaryReviewFailure, readCanaryReviewDiagnostic } from "../lib/transactions/canary-review-diagnostics.mts";
import { JUPITER_SWAP_PROGRAM } from "../lib/transactions/jupiter-managed-swap.mts";
import { investmentCosts } from "../lib/transactions/investment-costs.mts";
import { SOL_FEE_MINT } from "../lib/transactions/jupiter-economics.mts";
import { walletNetworks } from "../lib/portfolio/networks.mts";
import { clockAddress, readMintAmountEvidence, readMintClock } from "../lib/xstocks/mint-amounts.mts";
import { tokenPrograms } from "../lib/xstocks/catalog.mts";
import { createJupiterDiagnosticOrderGet } from "../lib/transactions/jupiter-quote-transport.mts";
import {
  diagnosticOrderExpiry, inspectJupiterDiagnosticOrder, inspectOrderInstructions, inspectOrderSigners,
  readOrderTokenAccount, takerTokenAddress, validateOrderLifetime,
} from "../lib/transactions/jupiter-order-inspection.mts";
import { simulateInspectedRfq, type RfqSimulation, type SimulationRpc } from "../lib/transactions/jupiter-simulation.mts";
import { readLookupTable, readReferencedLookupTables } from "../lib/transactions/lookup-tables.mts";
import { decodeV0Transaction, LOOKUP_TABLE_PROGRAM, resolveV0Transaction } from "../lib/transactions/wire.mts";

const key = (byte: number) => address(getBase58Decoder().decode(new Uint8Array(32).fill(byte)));
const fixtureKey = (byte: number) => createPrivateKey({ key: Buffer.concat([
  Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.alloc(32, byte),
]), format: "der", type: "pkcs8" });
const signerAddress = (byte: number) => address(getBase58Decoder().decode(
  createPublicKey(fixtureKey(byte)).export({ type: "spki", format: "der" }).subarray(-32)));
const taker = signerAddress(2);
const maker = signerAddress(3);
const gas = address("gasTzr94Pmp4Gf8vknQnqxeYxdgwFjbgdJa4msYRpnB");
const blockhash = key(6);
const compute = address("ComputeBudget111111111111111111111111111111");
const rfq = address("61DFfeTKM7trxYcPQCM78bJ794ddZprZpAwAnLiwTpYH");
const system = address("11111111111111111111111111111111");
const inputMint = { mint: address(walletNetworks.mainnet.usdcMint), tokenProgram: tokenPrograms[0], decimals: 6 };
const outputMint = { mint: address(canaryAsset.mint), tokenProgram: tokenPrograms[1], decimals: canaryAsset.decimals };
const input = { ...inputMint, ata: await takerTokenAddress(taker, inputMint), makerAta: await takerTokenAddress(maker, inputMint) };
const output = { ...outputMint, ata: await takerTokenAddress(taker, outputMint), makerAta: await takerTokenAddress(maker, outputMint) };
const now = Date.parse("2026-12-02T19:37:00Z");
const expiry = now + 30_000;
const slot = BigInt(200);
const amountIn = "10000000";
const amountOut = "2800000";
const request = { inputMint: input.mint, outputMint: output.mint, inputAtoms: amountIn };
const encoder = getCompiledTransactionMessageEncoder();

function packet(message: Parameters<typeof encoder.encode>[0]) {
  return Buffer.concat([Buffer.from([message.header.numSignerAccounts]), Buffer.alloc(64 * message.header.numSignerAccounts),
    Buffer.from(encoder.encode(message))]).toString("base64");
}

function altAccount(keys: readonly ReturnType<typeof key>[], extended = BigInt(198), start = 0, deactivated?: bigint) {
  const bytes = Buffer.alloc(56 + keys.length * 32);
  bytes.writeUInt32LE(1, 0);
  bytes.writeBigUInt64LE(deactivated ?? BigInt("18446744073709551615"), 4);
  bytes.writeBigUInt64LE(extended, 12);
  bytes[20] = start;
  bytes[21] = 1;
  bytes.set(getAddressEncoder().encode(maker), 22);
  keys.forEach((address, index) => bytes.set(getAddressEncoder().encode(address), 56 + index * 32));
  return { executable: false, owner: LOOKUP_TABLE_PROGRAM, data: [bytes.toString("base64"), "base64"] };
}

const baseMessage = { version: 0 as const, header: { numSignerAccounts: 1, numReadonlySignerAccounts: 0, numReadonlyNonSignerAccounts: 1 },
  staticAccounts: [taker, compute], lifetimeToken: blockhash, instructions: [] };

test("only referenced ALTs are read and loaded writables precede all loaded read-only accounts", async () => {
  const keys = [key(10), key(11)];
  const addrs = [key(20), key(21), key(22), key(23)];
  const alt = [altAccount(addrs.slice(0, 2)), altAccount(addrs.slice(2))];
  const messages: unknown[][] = [];
  const rpc = new Proxy(createSolanaRpc(walletNetworks.mainnet.rpcUrl), {
    get(_target, method) { return (...args: unknown[]) => ({ send: async () => {
      assert.equal(method, "getMultipleAccounts");
      messages.push(args);
      return { value: alt, context: { slot } };
    } }); },
  });
  const decoded = decodeV0Transaction(packet(baseMessage));
  const signal = AbortSignal.timeout(1_000);
  const empty = await readReferencedLookupTables(rpc, decoded, signal);
  assert.equal(empty.tables.size, 0);
  assert.equal(messages.length, 0);
  const withAlt = decodeV0Transaction(packet({ ...baseMessage, addressTableLookups: keys.map(lookupTableAddress => ({
    lookupTableAddress, writableIndexes: [1], readonlyIndexes: [0],
  })), instructions: [{ programAddressIndex: 1, accountIndices: [0, 2, 3, 4, 5] }] }));
  const loaded = await readReferencedLookupTables(rpc, withAlt, signal);
  assert.deepEqual(messages, [[keys, { commitment: "confirmed", encoding: "base64" }]]);
  const wire = await resolveV0Transaction(withAlt, loaded.tables);
  assert.equal(wire.version, 0);
  assert.deepEqual(wire.lookupTableAddresses, keys);
  assert.deepEqual(wire.accounts.map(item => [item.address, item.writable]),
    [[taker, true], [compute, false], [addrs[1], true], [addrs[3], true], [addrs[0], false], [addrs[2], false]]);
  await assert.rejects(resolveV0Transaction(withAlt, new Map()), /invalid-lookup-table/u);
  await assert.rejects(resolveV0Transaction(withAlt, new Map([[keys[0], readLookupTable(altAccount([addrs[0]], slot), slot)]])), /unresolved-lookup-index/u);
});

test("ALT runtime metadata rejects missing, malformed, wrong-owner and deactivating tables", () => {
  const good = altAccount([key(10), key(11)], slot, 1);
  assert.equal(readLookupTable(good, slot).activeAddressCount, 1);
  assert.equal(readLookupTable(good, slot + BigInt(1)).activeAddressCount, 2);
  for (const table of [
    null, { ...good, executable: true }, { ...good, owner: compute }, { ...good, data: ["AA==", "base64"] },
    altAccount([key(10)], slot + BigInt(1)), altAccount([key(10)], slot, 2), altAccount([key(10)], slot, 0, slot),
    { ...good, data: [Buffer.alloc(56).toString("base64"), "base64"] },
  ]) assert.throws(() => readLookupTable(table, slot));
});

const raw = {
  ...request, inputMint: input.mint, outputMint: output.mint, swapMode: "ExactIn", inAmount: amountIn, outAmount: amountOut,
  otherAmountThreshold: amountOut, slippageBps: 0, transactionVersion: 0, router: "jupiterz" as const, taker, maker,
  gasless: true, feeMint: input.mint, feeBps: 119, signatureFeeLamports: 15_000, prioritizationFeeLamports: 927,
  rentFeeLamports: 1_488_440, signatureFeePayer: maker, prioritizationFeePayer: maker, rentFeePayer: gas,
  expireAt: String(expiry / 1000), transaction: "",
};
const order: Parameters<typeof inspectOrderSigners>[1] = {
  ...request, outputAtoms: amountOut, minimumOutputAtoms: amountOut, slippageBps: 0, router: "jupiterz", taker, maker,
  gasless: true, feeBps: 119, platformFeeBps: 0, platformFeeAtoms: null, feeMint: input.mint,
  signaturePayer: maker, priorityPayer: maker, rentPayer: gas, signatureFee: 15_000,
  priorityFee: 927, rent: 1_488_440, providerExpiresAt: expiry, providerLastValidBlockHeight: null,
};

function rfqPacket({ takerPaysRent = false, existing = false, feeBps = 119, inputAtoms = amountIn, outputAtoms = amountOut } = {}) {
  const data = Buffer.alloc(37);
  data.set([168, 96, 183, 163, 92, 10, 40, 160]);
  data.writeBigUInt64LE(BigInt(inputAtoms), 8);
  data.writeBigUInt64LE(BigInt(outputAtoms), 16);
  data.writeBigInt64LE(BigInt(expiry / 1000), 24);
  data.writeUInt16LE(feeBps, 32);
  const keys = [maker, gas, taker, input.ata, input.makerAta, output.ata, output.makerAta, input.mint, input.tokenProgram,
    output.mint, output.tokenProgram, system, compute, ASSOCIATED_TOKEN_PROGRAM_ADDRESS, rfq].map(address);
  const price = Buffer.alloc(9);
  price[0] = 3;
  price.writeBigUInt64LE(BigInt(4632), 1);
  const message = {
    ...baseMessage,
    header: { numSignerAccounts: 3, numReadonlySignerAccounts: 0, numReadonlyNonSignerAccounts: 8 },
    staticAccounts: keys,
    instructions: [
      { programAddressIndex: 12, data: price },
      { programAddressIndex: 12, data: Uint8Array.of(2, 64, 13, 3, 0) },
      { programAddressIndex: 13, accountIndices: [1, 5, 2, 9, 11, 10], data: Uint8Array.of(1) },
      { programAddressIndex: 14, accountIndices: [2, 0, 3, 4, 5, 6, 7, 8, 9, 10, 11], data },
    ],
  };
  if (!takerPaysRent && !existing) return packet(message);
  const remap = (index: number) => index > 1 ? index - 1 : index === 1 ? 1 : 0;
  return packet({ ...message,
    header: { ...message.header, numSignerAccounts: 2, numReadonlyNonSignerAccounts: existing ? 7 : 8 },
    staticAccounts: keys.filter(key => key !== gas && (!existing || key !== ASSOCIATED_TOKEN_PROGRAM_ADDRESS)),
    instructions: message.instructions.filter(ix => !existing || ix.programAddressIndex !== 13)
      .map(ix => ({ ...ix, programAddressIndex: existing && ix.programAddressIndex === 14 ? 12 : remap(ix.programAddressIndex),
        accountIndices: ix.accountIndices?.map(remap) })),
  });
}

const wire = await resolveV0Transaction(decodeV0Transaction(rfqPacket()));
function tokenRpc(mint: { mint: string; tokenProgram: string; decimals: number }, owner: string, atoms: string) {
  return { executable: false, owner: mint.tokenProgram, data: { program: mint.tokenProgram === tokenPrograms[0] ? "spl-token" : "spl-token-2022",
    parsed: { type: "account", info: { mint: mint.mint, owner, state: "initialized", tokenAmount: { amount: atoms, decimals: mint.decimals } } } } };
}
const source = tokenRpc(input, taker, amountIn);
const makerSource = tokenRpc(input, maker, "100000000");
const makerDestination = tokenRpc(output, maker, "20000000");
const tokenAccounts = new Map<string, NonNullable<ReturnType<typeof readOrderTokenAccount>> | null>([
  [input.ata, readOrderTokenAccount(source)], [output.ata, null],
  [input.makerAta, readOrderTokenAccount(makerSource)], [output.makerAta, readOrderTokenAccount(makerDestination)],
]);

test("separates the third-position taker, market maker, rent signer and empty signature slots", async () => {
  assert.deepEqual(inspectOrderSigners(wire, order).signers.map(({ role, present }) => [role, present]),
    [["market-maker", false], ["jupiter-gas", false], ["taker", false]]);
  assert.equal(inspectOrderSigners(wire, order).takerIndex, 2);
  for (const bad of [
    { ...order, taker: key(9) }, { ...order, signaturePayer: taker }, { ...order, maker: taker },
    { ...order, gasless: false }, { ...order, rentPayer: key(9) }, { ...order, priorityPayer: taker },
  ]) assert.throws(() => inspectOrderSigners(wire, bad));
  const signedTaker = { ...wire, occupiedSignatureSlots: [false, false, true] };
  assert.throws(() => inspectOrderSigners(signedTaker, order), /unexpected-existing-taker-signature/u);
  assert.equal(inspectOrderSigners({ ...wire, occupiedSignatureSlots: [true, false, false] }, order).signers[0].present, true);
  const takerWire = await resolveV0Transaction(decodeV0Transaction(packet(baseMessage)));
  assert.equal(inspectOrderSigners(takerWire, { ...order, router: "metis", maker: null, gasless: false,
    signaturePayer: taker, priorityPayer: taker, rentPayer: taker }).sponsorship, "taker");
  const automaticWire = await resolveV0Transaction(decodeV0Transaction(packet({ ...baseMessage,
    staticAccounts: [gas, taker, compute], header: { ...baseMessage.header, numSignerAccounts: 2 },
  })));
  assert.equal(inspectOrderSigners(automaticWire, { ...order, router: "metis", maker: null,
    signaturePayer: gas, priorityPayer: gas }).sponsorship, "jupiter-automatic");
  assert.throws(() => inspectOrderSigners(automaticWire, { ...order, router: "okx", maker: null,
    signaturePayer: gas, priorityPayer: gas }), /unsupported-sponsorship/u);
});

test("checks JupiterZ fill intent, Token-2022 ATA creation and priority fee without claiming CPI effects", () => {
  const detail = inspectOrderInstructions(wire, order, input, output, tokenAccounts);
  assert.deepEqual(detail.findings, ["unverified-rfq-cpi-and-economic-effects"]);
  assert.equal(detail.unsupported.length, 0);
  assert.deepEqual(detail.instructions.map(item => item.kind), ["compute-price", "compute-limit", "create-ata", "jupiter-rfq-fill"]);
  assert.throws(() => inspectOrderInstructions(wire, { ...order, outputAtoms: "1" }, input, output, tokenAccounts), /rfq-fill-terms/u);
  assert.throws(() => inspectOrderInstructions(wire, { ...order, priorityFee: 928 }, input, output, tokenAccounts), /compute-price/u);
  assert.throws(() => inspectOrderInstructions(wire, { ...order, rentPayer: taker }, input, output, tokenAccounts), /unexpected-ata-create/u);
  assert.throws(() => inspectOrderInstructions(wire, order, input, output, new Map()), /missing-token-account-evidence/u);
  for (const changed of [
    { ...tokenAccounts.get(input.ata)!, owner: maker },
    { ...tokenAccounts.get(input.ata)!, mint: output.mint },
    { ...tokenAccounts.get(input.ata)!, delegated: true },
    { ...tokenAccounts.get(input.ata)!, initialized: false },
  ]) {
    const evidence = new Map(tokenAccounts);
    evidence.set(input.ata, changed);
    assert.throws(() => inspectOrderInstructions(wire, order, input, output, evidence), /unexpected-taker-token-account/u);
  }
});

test("unsupported programs stay unsupported and unexpected SOL, token transfers and authorities are rejected", () => {
  const change = (instruction: typeof wire.instructions[number]) => ({ ...wire, instructions: [...wire.instructions, instruction] });
  const foreign = change({ program: key(50), accounts: [], data: Uint8Array.of(0) });
  assert.deepEqual(inspectOrderInstructions(foreign, order, input, output, tokenAccounts).unsupported, ["unsupported-program-or-instruction"]);
  const forbidden = [
    { program: system, accounts: [], data: Uint8Array.of(2, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0) },
    { program: address(tokenPrograms[1]), accounts: [], data: Uint8Array.of(6) },
    { program: address(tokenPrograms[0]), accounts: [wire.accounts[0], wire.accounts[1], wire.accounts[2]],
      data: Uint8Array.of(3, 1, 0, 0, 0, 0, 0, 0, 0) },
  ];
  for (const instruction of forbidden) {
    assert.throws(() => inspectOrderInstructions(change(instruction), order, input, output, tokenAccounts), /unexpected-/u);
  }
});

test("holds independent provider, blockheight and observation lifetime checks", () => {
  assert.equal(diagnosticOrderExpiry(raw.expireAt, raw.router), expiry);
  assert.throws(() => diagnosticOrderExpiry(raw.expireAt, "metis"));
  assert.throws(() => diagnosticOrderExpiry(Number(raw.expireAt), raw.router));
  assert.doesNotThrow(() => validateOrderLifetime(order, now, now + 1, true, slot));
  assert.throws(() => validateOrderLifetime(order, now, now + 1, false, slot), /blockhash/u);
  assert.throws(() => validateOrderLifetime({ ...order, providerLastValidBlockHeight: slot - BigInt(1) }, now, now + 1, true, slot), /blockhash/u);
  assert.throws(() => validateOrderLifetime({ ...order, providerExpiresAt: now + 1 }, now, now + 1, true, slot), /provider/u);
  assert.throws(() => validateOrderLifetime({ ...order, providerExpiresAt: now + 60_000 }, now, now + 30_000, true, slot), /stale/u);
});

test("diagnostic pipeline requests only explicit RPC reads and cannot make an order eligible", async () => {
  const used: string[] = [];
  const rpc = new Proxy(createSolanaRpc(walletNetworks.mainnet.rpcUrl), {
    get(_target, method) { return (...args: unknown[]) => ({ send: async () => {
      used.push(String(method));
      if (method === "getGenesisHash") return walletNetworks.mainnet.genesis;
      if (method === "getMultipleAccounts") {
        assert.deepEqual(args[0], [input.ata, output.ata, input.makerAta, output.makerAta, input.mint, output.mint, clockAddress]);
        const mint = (trade: typeof input | typeof output) => ({ executable: false, owner: trade.tokenProgram, data: {
          program: trade.tokenProgram === tokenPrograms[0] ? "spl-token" : "spl-token-2022", space: 82,
          parsed: { type: "mint", info: { isInitialized: true, decimals: trade.decimals } },
        } });
        const clock = { owner: "Sysvar1111111111111111111111111111111111111", executable: false, data: {
          parsed: { type: "clock", info: { slot, unixTimestamp: Math.floor(now / 1000) } },
        } };
        return { value: [null, null, makerSource, makerDestination, mint(input), mint(output), clock], context: { slot } };
      }
      if (method === "isBlockhashValid") return { context: { slot }, value: true };
      if (method === "getEpochInfo") return { blockHeight: slot };
      throw new Error("Unexpected RPC call");
    } }); },
  });
  const base = { rpc, raw, request, taker, input, output, observedAt: now, now: () => now };
  assert.equal((await inspectJupiterDiagnosticOrder(base)).status, "missing-transaction");
  assert.deepEqual(used, []);
  const result = await inspectJupiterDiagnosticOrder({ ...base, raw: { ...raw, transaction: rfqPacket() } });
  assert.equal(result.status, "inconclusive");
  assert.equal(result.eligibleForExecution, false);
  assert.ok(!JSON.stringify(result).includes(rfqPacket()));
  assert.deepEqual(used, ["getGenesisHash", "getMultipleAccounts", "isBlockhashValid", "getEpochInfo"]);
  assert.equal((await inspectJupiterDiagnosticOrder({ ...base, raw: { ...raw, taker: maker, transaction: rfqPacket() } })).status, "rejected");
  const badRpc = new Proxy(rpc, { get(_target, method) {
    return () => ({ send: async () => {
      assert.equal(method, "getGenesisHash");
      throw new Error("invalid-opaque-upstream-detail");
    } });
  } });
  const rejected = await inspectJupiterDiagnosticOrder({ ...base, rpc: badRpc, raw: { ...raw, transaction: rfqPacket() } });
  assert.deepEqual(rejected, { status: "inconclusive", phase: "mainnet-genesis", reason: "inspection-evidence-unavailable", eligibleForExecution: false });
});

test("diagnostic HTTP GET is pinned to the order route, the supplied taker and exact v0 query", async () => {
  const calls: Array<{ url: URL; method: string | undefined }> = [];
  const get = createJupiterDiagnosticOrderGet(taker, { apiKey: () => "fixture-key", fetcher: async (url, init) => {
    calls.push({ url: new URL(String(url)), method: init?.method });
    assert.equal(init?.body, undefined);
    assert.equal(init?.redirect, "error");
    return Response.json({});
  } });
  await get(request, true);
  await get(request, false);
  await get(request, true, "metis");
  await get(request, true, { slippageBps: 50 });
  await get(request, false, { excludeRouter: "dflow" });
  assert.equal(calls.length, 5);
  assert.equal(calls[3].url.searchParams.get("slippageBps"), "50");
  assert.equal(calls[3].url.searchParams.has("excludeRouters"), false);
  assert.equal(calls[4].url.searchParams.get("excludeRouters"), "dflow");
  assert.equal(calls[4].url.searchParams.has("taker"), false);
  assert.equal(calls[2].url.searchParams.get("excludeRouters"), "jupiterz,dflow,okx");
  for (const [{ url, method }, useTaker] of [[calls[0], true], [calls[1], false]] as const) {
    assert.equal(method, "GET");
    assert.equal(url.origin + url.pathname, "https://api.jup.ag/swap/v2/order");
    assert.equal(url.searchParams.get("taker"), useTaker ? taker : null);
    assert.equal(url.searchParams.get("maxSupportedTransactionVersion"), "0");
    assert.equal(url.searchParams.size, useTaker ? 6 : 5);
  }
});

test("managed order transport aborts on its five-second deadline and does not retry", { timeout: 7_000 }, async () => {
  let requests = 0;
  const keepNodeAlive = setTimeout(() => {}, 6500);
  try {
    const get = createJupiterDiagnosticOrderGet(taker, { apiKey: () => "fixture-key", fetcher: (_url, init) => {
      requests++;
      return new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true }));
    } });
    const result = await get(request, true);
    assert.equal(result.kind, "timeout");
    assert.ok("retryAt" in result && result.retryAt! >= Date.now());
    assert.equal(requests, 1);
  } finally {
    clearTimeout(keepNodeAlive);
  }
});

const simulationClock = readMintClock({
  owner: "Sysvar1111111111111111111111111111111111111", executable: false,
  data: { parsed: { type: "clock", info: { slot, unixTimestamp: Math.floor(now / 1000) } } },
}, slot, now);
const outputEvidence = readMintAmountEvidence({
  owner: tokenPrograms[1], executable: false, data: { program: "spl-token-2022", space: 82,
    parsed: { type: "mint", info: { decimals: 8, isInitialized: true } } },
}, { ...outputMint, cluster: "mainnet" }, simulationClock);
const rfqSimulation: RfqSimulation = {
  encoded: rfqPacket(), wire, taker, maker, rentPayer: gas, input, output, inputAtoms: amountIn, outputAtoms: amountOut,
  minimumOutputAtoms: amountOut, feeLamports: BigInt(15927), rentLamports: 1_488_440, minContextSlot: slot as Slot,
  expiresAt: expiry, outputMintEvidence: outputEvidence, outputAccountExtensions: [15, 27], now: () => now,
};

function fundedSimulationFixture() {
  let expectedPacket = rfqSimulation.encoded;
  const addresses = wire.accounts.filter(account => account.writable).map(account => String(account.address));
  const rent = 1_559_560;
  const fee = 15927;
  const snapshot = (owner: string, lamports: number, data = Buffer.alloc(0)) =>
    ({ executable: false, owner, lamports: BigInt(lamports), data: [data.toString("base64"), "base64"] });
  const token = (leg: { mint: string; tokenProgram: string }, owner: string, atoms: string, delegate = false) => {
    const extended = leg.tokenProgram === tokenPrograms[1];
    const bytes = Buffer.alloc(extended ? 179 : 165);
    bytes.set(getAddressEncoder().encode(address(leg.mint)));
    bytes.set(getAddressEncoder().encode(address(owner)), 32);
    bytes.writeBigUInt64LE(BigInt(atoms), 64);
    if (delegate) bytes.writeUInt32LE(1, 72);
    bytes[108] = 1;
    if (extended) {
      bytes[165] = 2;
      bytes.writeUInt16LE(7, 166);
      bytes.writeUInt16LE(27, 170);
      bytes.writeUInt16LE(15, 174);
      bytes.writeUInt16LE(1, 176);
    }
    return snapshot(leg.tokenProgram, extended ? rent : 1_488_440, bytes);
  };
  const native = (key: string, leg: typeof input | typeof output, owner: string, atoms: string) => ({
    accountIndex: BigInt(wire.accounts.findIndex(account => account.address === key)), mint: leg.mint, programId: leg.tokenProgram,
    owner, uiTokenAmount: { amount: atoms, decimals: BigInt(leg.decimals) },
  });
  const marketSol = 2_000_000;
  const gasSol = 4_000_000;
  const pre = [
    snapshot(system, marketSol), snapshot(system, gasSol), null, token(input, taker, amountIn),
    token(input, maker, "20000000"), null, token(output, maker, "5000000"),
  ];
  const post = [
    snapshot(system, marketSol - fee), snapshot(system, gasSol - rent), snapshot(system, 0), token(input, taker, "0"),
    token(input, maker, "30000000"), token(output, taker, amountOut), token(output, maker, "2200000"),
  ];
  const parsed = (programId: string, type: string, info: Record<string, unknown>) => ({
    programId, stackHeight: 2, parsed: { type, info },
  });
  const value = {
    err: null as unknown,
    unitsConsumed: BigInt(40_000), fee: BigInt(fee), accounts: post,
    preBalances: wire.accounts.map((_key, i) => pre[i]?.lamports ?? BigInt(0)),
    postBalances: wire.accounts.map((_key, i) => post[i]?.lamports ?? BigInt(0)),
    preTokenBalances: [native(input.ata, input, taker, amountIn), native(input.makerAta, input, maker, "20000000"),
      native(output.makerAta, output, maker, "5000000")],
    postTokenBalances: [native(input.ata, input, taker, "0"), native(input.makerAta, input, maker, "30000000"),
      native(output.ata, output, taker, amountOut), native(output.makerAta, output, maker, "2200000")],
    innerInstructions: [
      { index: 2, instructions: [
        parsed(output.tokenProgram, "getAccountDataSize", { mint: output.mint }),
        parsed(system, "createAccount", { source: gas, newAccount: output.ata, owner: output.tokenProgram, space: 179, lamports: rent }),
        parsed(output.tokenProgram, "initializeImmutableOwner", { account: output.ata }),
        parsed(output.tokenProgram, "initializeAccount3", { account: output.ata, mint: output.mint, owner: taker }),
      ] },
      { index: 3, instructions: [
        parsed(input.tokenProgram, "transfer", { source: input.ata, destination: input.makerAta, authority: taker, amount: amountIn }),
        parsed(output.tokenProgram, "transferChecked", { source: output.makerAta, destination: output.ata, authority: maker,
          mint: output.mint, tokenAmount: { amount: amountOut, decimals: 8 } }),
      ] },
    ],
    loadedAddresses: { readonly: [], writable: [] },
  };
  const simulationContext = { slot: slot + BigInt(1) };
  const calls: string[] = [];
  const rpc = new Proxy({} as SimulationRpc, { get(_target, method) {
    return (...args: unknown[]) => ({ send: async () => {
      calls.push(String(method));
      if (method === "getMultipleAccounts") {
        assert.deepEqual(args[0], addresses);
        return { context: { slot }, value: pre };
      }
      if (method === "simulateTransaction") {
        assert.equal(args[0], expectedPacket);
        assert.deepEqual(args[1], { encoding: "base64", commitment: "confirmed", sigVerify: false, replaceRecentBlockhash: false,
          innerInstructions: true, minContextSlot: slot, accounts: { addresses, encoding: "base64" } });
        return { context: simulationContext, value };
      }
      if (method === "getMinimumBalanceForRentExemption") {
        assert.equal(args[0], BigInt(179));
        return BigInt(rent);
      }
      throw new Error("Unexpected RPC method");
    } });
  } });
  return { rpc, value, token, calls, simulationContext, pre, native, snapshot,
    expectPacket: (packet: string) => { expectedPacket = packet; } };
}

test("Owner review prepares a sponsored live-profile fixture with positive SOL and reports the first rejected gate", async () => {
  const fixture = fundedSimulationFixture();
  const { pre, value, snapshot } = fixture;
  pre[2] = value.accounts[2] = snapshot(system, 42);
  value.preBalances[2] = value.postBalances[2] = BigInt(42);
  const mint = (leg: typeof inputMint | typeof outputMint) => ({ executable: false, owner: leg.tokenProgram, data: {
    program: leg.tokenProgram === tokenPrograms[0] ? "spl-token" : "spl-token-2022", space: 82,
    parsed: { type: "mint", info: { isInitialized: true, decimals: leg.decimals, ...(leg.tokenProgram === tokenPrograms[1] ? {
      extensions: [{ extension: "transferHook", state: { programId: null } }, { extension: "pausableConfig", state: { paused: false } }],
    } : {}) } },
  } });
  const clock = { owner: "Sysvar1111111111111111111111111111111111111", executable: false,
    data: { parsed: { type: "clock", info: { slot, unixTimestamp: now / 1000 } } } };
  const config = {
    environment: "gecko-mainnet", network: "mainnet", wallet: taker, ownerId: "did:privy:fixture",
    appId: "fixture", appSecret: "synthetic", rpcUrl: "https://rpc.example.invalid",
    capabilities: { balances: true, orders: true, approval: true, reservations: true, signing: true, execution: true },
    authorizationFrom: now - 1000, authorizationUntil: expiry, executionPolicy: { ...proposedInvestmentPolicy, approved: true },
  } as Parameters<typeof createCanaryReader>[0];
  let validBlockhash = true;
  let mintEvidence = mint(output);
  const parsed = new Map<string, unknown>([
    [input.ata, source], [output.ata, null], [input.makerAta, makerSource], [output.makerAta, makerDestination],
    [input.mint, mint(input)], [clockAddress, clock],
  ]);
  const rpc = {
    getGenesisHash: () => ({ send: async () => walletNetworks.mainnet.genesis }),
    getEpochInfo: () => ({ send: async () => ({ blockHeight: slot }) }),
    isBlockhashValid: () => ({ send: async () => ({ context: { slot }, value: validBlockhash }) }),
    getMultipleAccounts: (keys: string[], options: { encoding: string; commitment: string }) => {
      if (options.encoding === "base64" && options.commitment === "confirmed") {
        return fixture.rpc.getMultipleAccounts(keys.map(address), { encoding: "base64", commitment: "confirmed" });
      }
      return { send: async () => ({ context: { slot }, value: options.encoding === "base64" ? [pre[3], null] :
        keys.map(key => key === output.mint ? mintEvidence : parsed.get(key)) }) };
    },
    simulateTransaction: fixture.rpc.simulateTransaction,
    getMinimumBalanceForRentExemption: fixture.rpc.getMinimumBalanceForRentExemption,
  } as unknown as ReturnType<typeof createSolanaRpc>;
  const good = { ...raw, priceImpact: -0.1, requestId: "fixture-order", transaction: rfqPacket() };
  const reader = (order: unknown = good, status: 200 | 400 = 200) => createCanaryReader(config, async () => "0", {
    rpc, now: () => now,
    verify: async () => ({ userId: config.ownerId, sessionId: "fixture-session", expiresAt: expiry / 1000 }),
    associated: async () => [config.wallet],
    orderGet: async (_request, withTaker, only) => {
      assert.equal(withTaker, true);
      assert.equal(only, "jupiterz");
      return { kind: "response", body: order, status };
    },
  });
  const review = (order?: unknown, status?: 200 | 400, atoms = amountIn) => reader(order, status).prepareOrder("fixture-token", taker, "buy", atoms);
  const result = await review();
  await review({ ...good, platformFee: { feeMint: input.mint, feeBps: 10 } });
  assert.equal(result.eligibleForExecution, false);
  assert.equal(result.display.input, "10");
  assert.equal(result.inspection.simulation.effects.takerSolLamportsAfter, "42");

  async function rejected(promise: Promise<unknown>, code: string, phase?: string, reason?: string, profileReason?: string,
    metadata?: Record<string, number>) {
    await assert.rejects(promise, error => {
      const diagnostic = canaryReviewFailure(error, "unexpected_review_failure");
      assert.equal(diagnostic.code, code);
      assert.equal(diagnostic.phase, phase);
      assert.equal(diagnostic.reason, reason);
      assert.equal(diagnostic.profileReason, profileReason);
      if (metadata) assert.deepEqual(diagnostic.metadata, metadata);
      assert.doesNotMatch(JSON.stringify(diagnostic), new RegExp([taker, maker, "fixture-token", "private-provider-text"].join("|")));
      return true;
    });
  }

  await rejected(review(good, 200, "10000001"), "policy_buy_amount");
  await rejected(review({ error: "private-provider-text", errorCode: 3 }, 400), "jupiter_http_rejection");
  await rejected(review({ ...good, transaction: "", errorCode: 2 }), "jupiter_order_unavailable", undefined, "jupiterz");
  await rejected(review({ ...good, router: "metis" }), "jupiter_router_mismatch", undefined, "metis");
  await rejected(review({ ...good, transaction: "broken" }), "inspection_failed", "wire-decoding", "invalid-transaction-encoding");
  await rejected(review({ ...good, signatureFeePayer: taker }), "inspection_failed", "signer-policy", "fee-payer-mismatch");
  await rejected(review({ ...good, rentFeePayer: taker, transaction: rfqPacket({ takerPaysRent: true }) }),
    "simulation_profile", "simulation-profile", "unreviewed-simulation-profile", "profile-taker-rent-payer");
  await rejected(review({ ...good, prioritizationFeeLamports: 928 }), "inspection_failed", "instruction-policy", "fee-compute-price-mismatch");
  await rejected(review({ ...good, expireAt: null }), "inspection_failed", "instruction-policy", "missing-provider-expiry");
  validBlockhash = false;
  await rejected(review(), "inspection_failed", "blockhash-and-order-lifetime", "expired-order-blockhash");
  validBlockhash = true;
  value.err = { InstructionError: [3, { Custom: 42 }] };
  await rejected(review(), "simulation_rpc_error", "simulation-rpc", "instruction-error");
  value.err = null;
  value.postBalances[2] += BigInt(1);
  await rejected(review(), "simulation_evidence", "simulation-effects", "unexpected-taker-sol-change");
  value.postBalances[2] -= BigInt(1);
  await rejected(review({ ...good, priceImpact: -2 }), "policy_price_impact", undefined, undefined, undefined,
    { actual: 200, limit: 150 });
  await rejected(review({ ...good, slippageBps: 1 }), "policy_slippage", undefined, undefined, undefined,
    { actual: 1, limit: 0 });
  fixture.expectPacket(rfqPacket({ feeBps: 126 }));
  await rejected(review({ ...good, feeBps: 126, transaction: rfqPacket({ feeBps: 126 }) }), "policy_trading_fee", undefined, undefined, undefined,
    { actual: 126, limit: 125 });
  mintEvidence = { ...mintEvidence, executable: true };
  await rejected(review(), "mint_evidence");
});

test("review telemetry drops unknown fields, arbitrary strings and out-of-range numbers", () => {
  assert.deepEqual(readCanaryReviewDiagnostic({
    code: "inspection_failed", phase: "wire-decoding", reason: "session-secret", transaction: rfqPacket(),
    metadata: { httpStatus: 200, gasless: 2, programErrorCode: 42, slippageBps: "10", rpcUrl: "secret", actual: Infinity },
  }), { code: "inspection_failed", phase: "wire-decoding", metadata: { httpStatus: 200, programErrorCode: 42 } });
  assert.equal(readCanaryReviewDiagnostic({ code: "private-provider-text" }), undefined);
  assert.deepEqual(canaryReviewFailure(new Error("postgres connection password"), "db_review_save"), { code: "db_review_save" });
});

test("unsigned funded simulation reconciles same-bank deltas, CPI, exact original packet, fees and ATA rent", async () => {
  const { rpc, calls } = fundedSimulationFixture();
  const result = await simulateInspectedRfq(rpc, rfqSimulation);
  assert.equal(result.status, "verified");
  assert.equal(result.eligibleForExecution, false);
  assert.equal(result.missingProviderSignatures, true);
  assert.equal(result.preSlot, "200");
  assert.equal(result.slot, "201");
  assert.equal(result.effects?.usdcDebitAtoms, amountIn);
  assert.equal(result.effects?.xstockCreditAtoms, amountOut);
  assert.equal(result.effects?.feeLamports, "15927");
  assert.equal(result.effects?.ata.actualSize, 179);
  assert.equal(result.effects?.ata.reportedDifferenceLamports, "71120");
  assert.deepEqual(calls, ["getMultipleAccounts", "simulateTransaction", "getMinimumBalanceForRentExemption"]);
  assert.ok(!JSON.stringify(result).includes(rfqSimulation.encoded));
});

test("simulation errors are sanitized and never reported as verified effects", async () => {
  const { rpc, value } = fundedSimulationFixture();
  value.err = { InstructionError: [2, { Custom: 1 }], raw: "private upstream text" };
  const result = await simulateInspectedRfq(rpc, rfqSimulation);
  assert.equal(result.status, "simulation-error");
  assert.deepEqual(result.error, { instructionIndex: "2", customCode: "1" });
  assert.ok(!JSON.stringify(result).includes("private"));
  assert.equal(result.eligibleForExecution, false);
});

test("rejects missing or malformed native balances, excess debit and inadequate output", async () => {
  for (const [change, reason] of [
    [(f: ReturnType<typeof fundedSimulationFixture>) => { f.value.preBalances.length = 0; }, "invalid-native-lamport-balances"],
    [(f: ReturnType<typeof fundedSimulationFixture>) => { f.value.preTokenBalances.splice(0, 1); }, "token-pre-snapshot-mismatch"],
    [(f: ReturnType<typeof fundedSimulationFixture>) => {
      f.value.accounts[3] = f.token(input, taker, "1");
      f.value.postTokenBalances[0].uiTokenAmount.amount = "1";
    }, "unexpected-usdc-debit"],
    [(f: ReturnType<typeof fundedSimulationFixture>) => {
      f.value.accounts[5] = f.token(output, taker, "1");
      f.value.postTokenBalances[2].uiTokenAmount.amount = "1";
    }, "insufficient-xstock-output"],
    [(f: ReturnType<typeof fundedSimulationFixture>) => { f.value.preBalances[2] = BigInt(1); }, "unexpected-taker-sol-change"],
    [(f: ReturnType<typeof fundedSimulationFixture>) => { f.value.postBalances[8] = BigInt(1); }, "unexpected-lamport-effects"],
    [(f: ReturnType<typeof fundedSimulationFixture>) => { f.value.accounts[3] = f.token(input, maker, "0"); }, "unexpected-token-owner-or-mint"],
    [(f: ReturnType<typeof fundedSimulationFixture>) => { f.value.accounts[3] = f.token(input, taker, "0", true); }, "unexpected-token-authority-or-state"],
    [(f: ReturnType<typeof fundedSimulationFixture>) => { f.value.innerInstructions[0].instructions[1].parsed.info.space = 165; }, "unexpected-ata-creation-cpi"],
    [(f: ReturnType<typeof fundedSimulationFixture>) => { f.value.innerInstructions[1].instructions[1].parsed.type = "approve"; }, "unsupported-cpi-instruction"],
    [(f: ReturnType<typeof fundedSimulationFixture>) => { f.simulationContext.slot = slot - BigInt(1); }, "stale-or-replaced-simulation"],
  ] as const) {
    const fixture = fundedSimulationFixture();
    change(fixture);
    const result = await simulateInspectedRfq(fixture.rpc, rfqSimulation);
    assert.equal(result.status, "inconclusive");
    assert.equal(result.reason, reason);
    assert.equal(result.eligibleForExecution, false);
  }
});

test("stale, signed or modified packets cannot reach unsigned simulation", async () => {
  const { rpc, calls } = fundedSimulationFixture();
  const signed = Buffer.from(rfqSimulation.encoded, "base64");
  signed[1] = 6;
  const wrong = packet(baseMessage);
  for (const invalid of [
    { ...rfqSimulation, now: () => expiry },
    { ...rfqSimulation, encoded: signed.toString("base64") },
    { ...rfqSimulation, encoded: wrong },
  ]) {
    const result = await simulateInspectedRfq(rpc, invalid);
    assert.equal(result.status, "inconclusive");
    assert.equal(result.eligibleForExecution, false);
  }
  assert.deepEqual(calls, []);
});

test("unsigned buy validates a partial balance debit with unchanged positive taker SOL", async () => {
  const { rpc, pre, value, token, snapshot } = fundedSimulationFixture();
  pre[2] = value.accounts[2] = snapshot(system, 42);
  value.preBalances[2] = value.postBalances[2] = BigInt(42);
  pre[3] = token(input, taker, "15000001");
  value.preTokenBalances[0].uiTokenAmount.amount = "15000001";
  value.accounts[3] = token(input, taker, "5000001");
  value.postTokenBalances[0].uiTokenAmount.amount = "5000001";
  const result = await simulateInspectedRfq(rpc, rfqSimulation);
  assert.equal(result.status, "verified");
  assert.equal(result.effects?.inputAtomsBefore, "15000001");
  assert.equal(result.effects?.inputDebitAtoms, amountIn);
  assert.equal(result.effects?.takerSolLamportsAfter, "42");
  assert.equal(result.eligibleForExecution, false);
});

test("existing destination has an exact two-signer layout and zero rent or account creation", async () => {
  const { message } = decodeV0Transaction(rfqPacket());
  const remap = (index: number) => index < 1 ? index : index - 1;
  const encoded = packet({ ...message, header: { ...message.header, numSignerAccounts: 2 },
    staticAccounts: message.staticAccounts.filter((_, i) => i !== 1),
    instructions: message.instructions.filter((_, i) => i !== 2).map(ix => ({
      ...ix, programAddressIndex: remap(ix.programAddressIndex), accountIndices: ix.accountIndices?.map(remap),
    })),
  });
  const existing = await resolveV0Transaction(decodeV0Transaction(encoded));
  const meta = { ...order, rent: 0, rentPayer: null };
  assert.equal(inspectOrderSigners(existing, meta).takerIndex, 1);
  const accounts = new Map(tokenAccounts);
  accounts.set(output.ata, readOrderTokenAccount(tokenRpc(output, taker, "5")));
  assert.deepEqual(inspectOrderInstructions(existing, meta, input, output, accounts).unsupported, []);

  const { pre, value, token, native } = fundedSimulationFixture();
  pre[5] = token(output, taker, "5");
  value.accounts[5] = token(output, taker, String(BigInt(amountOut) + BigInt(5)));
  value.preBalances[5] = value.postBalances[5];
  value.preTokenBalances.push(native(output.ata, output, taker, "5"));
  value.postTokenBalances[2].uiTokenAmount.amount = String(BigInt(amountOut) + BigInt(5));
  for (const row of [...value.preTokenBalances, ...value.postTokenBalances]) row.accountIndex -= BigInt(1);
  value.innerInstructions.shift();
  value.innerInstructions[0].index = 2;
  for (const rows of [pre, value.accounts, value.preBalances, value.postBalances]) rows.splice(1, 1);
  const rpc = {
    getMultipleAccounts: () => ({ send: async () => ({ value: pre, context: { slot } }) }),
    simulateTransaction: () => ({ send: async () => ({ value, context: { slot } }) }),
  } as unknown as SimulationRpc;
  const profile = { ...rfqSimulation, encoded, wire: existing, createsOutput: false, rentLamports: 0, rentPayer: maker };
  const result = await simulateInspectedRfq(rpc, profile);
  assert.equal(result.status, "verified");
  assert.equal(result.effects?.xstockAtomsBefore, "5");
  assert.equal(result.effects?.ata.rentLamports, "0");
  assert.equal(result.eligibleForExecution, false);
  const unknown = await simulateInspectedRfq(rpc, { ...profile, rentLamports: null });
  assert.equal(unknown.status, "inconclusive");
  assert.equal(unknown.reason, "unverified-reported-rent");
});

test("reviewed JupiterZ two-signer sells into existing USDC pass with partial and exact raw maximum inputs", async () => {
  const sellInput = output;
  const sellOutput = input;
  const usdcEvidence = readMintAmountEvidence({
    owner: sellOutput.tokenProgram, executable: false, data: { program: "spl-token", space: 82,
      parsed: { type: "mint", info: { decimals: sellOutput.decimals, isInitialized: true } } },
  }, { ...sellOutput, cluster: "mainnet" }, simulationClock);
  const stockAvailable = BigInt(2_962_123);
  const sellProceeds = BigInt(10_432_597);
  const base = decodeV0Transaction(rfqPacket()).message;
  const keys = [maker, taker, sellInput.ata, sellInput.makerAta, sellOutput.ata, sellOutput.makerAta,
    sellInput.mint, sellInput.tokenProgram, sellOutput.mint, sellOutput.tokenProgram, system, compute, rfq].map(address);
  const { snapshot, token } = fundedSimulationFixture();
  for (const [spend, takerSol] of [[stockAvailable / BigInt(2), 0], [stockAvailable, 42]] as const) {
    const data = Buffer.from(base.instructions[3].data!);
    data.writeBigUInt64LE(spend, 8);
    data.writeBigUInt64LE(sellProceeds, 16);
    const encoded = packet({ ...base, staticAccounts: keys,
      header: { numSignerAccounts: 2, numReadonlySignerAccounts: 0, numReadonlyNonSignerAccounts: 7 },
      instructions: [...base.instructions.slice(0, 2).map(ix => ({ ...ix, programAddressIndex: 11 })),
        { programAddressIndex: 12, accountIndices: [1, 0, 2, 3, 4, 5, 6, 7, 8, 9, 10], data }],
    });
    const sellWire = await resolveV0Transaction(decodeV0Transaction(encoded));
    const stockIn = String(spend);
    const cashOut = String(sellProceeds);
    const preQuantities = [stockAvailable, BigInt(0), BigInt(1), BigInt(20_000_000)];
    const postQuantities = [stockAvailable - spend, spend, BigInt(1) + sellProceeds, BigInt(20_000_000) - sellProceeds];
    const legs = [sellInput, sellInput, sellOutput, sellOutput];
    const owners = [taker, maker, taker, maker];
    const tokenEvidence = new Map(keys.slice(2, 6).map((key, i) =>
      [key, readOrderTokenAccount(tokenRpc(legs[i], owners[i], String(preQuantities[i])))]));
    const sellOrder = { ...order, inputMint: sellInput.mint, outputMint: sellOutput.mint,
      inputAtoms: stockIn, outputAtoms: cashOut, minimumOutputAtoms: cashOut, rent: 0, rentPayer: null };
    assert.equal(inspectOrderSigners(sellWire, sellOrder).takerIndex, 1);
    assert.deepEqual(inspectOrderInstructions(sellWire, sellOrder, sellInput, sellOutput, tokenEvidence).unsupported, []);
    const tokens = (values: readonly bigint[]) => values.map((atoms, i) => token(legs[i], owners[i], String(atoms)));
    const tokenRows = (values: readonly bigint[]) => values.map((atoms, i) => ({
      accountIndex: i + 2, mint: legs[i].mint, programId: legs[i].tokenProgram, owner: owners[i],
      uiTokenAmount: { amount: String(atoms), decimals: legs[i].decimals },
    }));
    const pre = [snapshot(system, 2_000_000), snapshot(system, takerSol), ...tokens(preQuantities)];
    const post = [snapshot(system, 2_000_000 - 15_927), snapshot(system, takerSol), ...tokens(postQuantities)];
    const value = { err: null, fee: BigInt(15_927), unitsConsumed: BigInt(40_000), accounts: post,
      preBalances: keys.map((_, i) => pre[i]?.lamports ?? BigInt(0)),
      postBalances: keys.map((_, i) => post[i]?.lamports ?? BigInt(0)),
      preTokenBalances: tokenRows(preQuantities), postTokenBalances: tokenRows(postQuantities),
      innerInstructions: [{ index: 2, instructions: [
        { programId: sellInput.tokenProgram, stackHeight: 2, parsed: { type: "transferChecked",
          info: { source: sellInput.ata, destination: sellInput.makerAta, authority: taker, mint: sellInput.mint,
            tokenAmount: { amount: stockIn, decimals: sellInput.decimals } } } },
        { programId: sellOutput.tokenProgram, stackHeight: 2, parsed: { type: "transfer",
          info: { source: sellOutput.makerAta, destination: sellOutput.ata, authority: maker, amount: cashOut } } },
      ] }],
    };
    const rpc = {
      getMultipleAccounts: () => ({ send: async () => ({ value: pre, context: { slot } }) }),
      simulateTransaction: () => ({ send: async () => ({ value, context: { slot } }) }),
    } as unknown as SimulationRpc;
    const verified = await simulateInspectedRfq(rpc, { ...rfqSimulation, encoded, wire: sellWire,
      createsOutput: false, rentLamports: 0, rentPayer: maker, input: sellInput, output: sellOutput,
      inputAtoms: stockIn, outputAtoms: cashOut, minimumOutputAtoms: cashOut, outputMintEvidence: usdcEvidence,
      outputAccountExtensions: [] });
    assert.equal(verified.status, "verified");
    assert.equal(verified.effects?.inputDebitAtoms, stockIn);
    assert.equal(verified.effects?.outputCreditAtoms, cashOut);
    assert.equal(verified.effects?.ata.rentLamports, "0");
    assert.equal(verified.effects?.takerSolLamportsAfter, String(takerSol));
  }
});

const wrapped = { mint: address(SOL_FEE_MINT), tokenProgram: tokenPrograms[0], decimals: 9 };
const makerWrapped = await takerTokenAddress(maker, wrapped);
const [tempWrapped] = await getProgramDerivedAddress({ programAddress: rfq,
  seeds: ["temporary-wsol-token-account", getAddressEncoder().encode(maker)] });

function nativeFundingPacket(inputAtoms: string, outputAtoms: string, unwrap: boolean) {
  const fill = Buffer.alloc(37);
  fill.set([168, 96, 183, 163, 92, 10, 40, 160]);
  fill.writeBigUInt64LE(BigInt(inputAtoms), 8);
  fill.writeBigUInt64LE(BigInt(outputAtoms), 16);
  fill.writeBigInt64LE(BigInt(expiry / 1000), 24);
  fill.writeUInt16LE(2, 32);
  const price = Buffer.alloc(9);
  price[0] = 3;
  price.writeBigUInt64LE(BigInt(4632), 1);
  const offset = unwrap ? 2 : 0;
  const program = 9 + offset;
  return packet({ ...baseMessage,
    header: { numSignerAccounts: 2, numReadonlySignerAccounts: 0, numReadonlyNonSignerAccounts: 6 },
    staticAccounts: [maker, taker, input.ata, input.makerAta, ...(unwrap ? [makerWrapped, tempWrapped] : []),
      input.mint, wrapped.mint, input.tokenProgram, system, compute, rfq].map(address),
    instructions: [
      { programAddressIndex: 8 + offset, data: price },
      { programAddressIndex: 8 + offset, data: Uint8Array.of(2, 64, 13, 3, 0) },
      { programAddressIndex: program, accountIndices: [1, 0, 2, 3, program, unwrap ? 4 : program,
        4 + offset, 6 + offset, 5 + offset, 6 + offset, 7 + offset, ...(unwrap ? [5] : [])], data: fill },
    ],
  });
}

function planningFixture({ nativeBalance = 0, sponsorship = "taker", def = "jupiterz", existing = false,
  badFunding = false, rejectFundingCpi = false, inconsistentNative = false, stale = false,
  alternativeSponsorship = false, reduceUnavailable = false, unknownInstruction = false,
  rejectFirst = false, missingFee = false, sell = false, unwrap = true,
  valuationOverride = {}, reducedOnlyMetis = false, metisSetup = false,
  metisSponsor = false, metisOutputReadonly = false, metisTransfer = false, metisSlippage = 100, reducedSponsored = false,
  managed = false, withheldMinimum = false, dangerousCpi = false, simulationMismatch = false, nativeExtras = false,
  returnedVersion = 0, managedRouter = "metis", unknownSigner = false, unsafeWritable = false,
  transient = [], throttleSuggestion = false, requestCapacity = Infinity,
  split = false, sharedRoute = false, belowMinimum = false, longWindow = false, stressRequests = false, avoidSponsoredFallback = false, worseSponsoredFallback = false,
  executionPolicy = { ...proposedInvestmentPolicy, approved: true, saleRequiresCampaignPurchase: !sell }, quotedOutput = amountOut, fallbackOutput, simulatedCredit = 0,
  platformFeeBps,
}: { nativeBalance?: number; sponsorship?: "taker" | "jupiter"; def?: string; existing?: boolean; badFunding?: boolean;
  rejectFundingCpi?: boolean; inconsistentNative?: boolean; stale?: boolean; alternativeSponsorship?: boolean;
  reduceUnavailable?: boolean; unknownInstruction?: boolean; rejectFirst?: boolean; missingFee?: boolean; sell?: boolean;
  unwrap?: boolean; valuationOverride?: Record<string, unknown>;
  reducedOnlyMetis?: boolean; metisSetup?: boolean; metisSponsor?: boolean; metisOutputReadonly?: boolean;
  metisTransfer?: boolean; metisSlippage?: number; reducedSponsored?: boolean;
  managed?: boolean; withheldMinimum?: boolean; dangerousCpi?: boolean; simulationMismatch?: boolean; nativeExtras?: boolean;
  returnedVersion?: number; managedRouter?: "metis" | "dflow" | "okx" | "future-router"; unknownSigner?: boolean; unsafeWritable?: boolean;
  transient?: ("no-route" | "quote-only" | "expired" | "balance" | "rfq-build" | "invalid-request")[];
  throttleSuggestion?: boolean; requestCapacity?: number;
  split?: boolean; sharedRoute?: boolean; belowMinimum?: boolean; longWindow?: boolean; stressRequests?: boolean; avoidSponsoredFallback?: boolean; worseSponsoredFallback?: boolean;
  executionPolicy?: InvestmentExecutionPolicy; quotedOutput?: string; fallbackOutput?: string; simulatedCredit?: number; platformFeeBps?: number } = {}) {
  const { token, snapshot } = fundedSimulationFixture();
  const rent = 1_559_560;
  const walletRent = 650_240;
  const rent165 = 1_488_440;
  const priority = 927;
  const spendable = "10000000";
  let activeNativeBalance = nativeBalance;
  let timestamp = now;
  let rejectPurchase = false;
  let sessionId = "fixture";
  let managedOrderRevision = 0;
  let currentOrder: { transaction: string; inputMint: string; outputMint: string; inAmount: string; outAmount: string;
    signatureFeeLamports: number; rentFeePayer: string | null; prioritizationFeeLamports?: number; router?: string };
  const orderPackets = new Map<string, typeof currentOrder>();
  let final: { encoded: string; message: { accountKeys: unknown[] }; meta: unknown; signatures: string[] } | null = null;
  let finalCreditVariation = BigInt(0);
  let simulationVariation = BigInt(0);
  const calls: { atoms: string; only: Parameters<ReturnType<typeof createJupiterDiagnosticOrderGet>>[2]; taker: boolean; funding: boolean }[] = [];
  const pinsJupiterz = (only: typeof calls[number]["only"]) => only === "jupiterz" ||
    (typeof only === "object" && only.excludeRouters?.length === 3 && !only.excludeRouters.includes("jupiterz"));
  const simulations: string[] = [];
  const metisTable = key(40);
  const liquidityProgram = key(60);
  const intermediateMint = key(61);
  const event = address("D8cy77BBepLMngZx6ZukaTff5hCt1HrWyKk3Hnd9oitf");
  const [assetFrom, assetTo] = sell ? [output, input] : [input, output];
  const platformFeeAccount = key(21);
  const lookupKeys = managed ? [assetFrom.ata, assetTo.ata, assetFrom.makerAta, assetTo.makerAta,
    ...(platformFeeBps ? [platformFeeAccount] : [])] : [input.ata, output.ata];
  const mintAccount = (leg: Parameters<typeof tokenRpc>[0]) => ({
    executable: false, owner: leg.tokenProgram, data: {
      program: leg.tokenProgram === tokenPrograms[0] ? "spl-token" : "spl-token-2022", space: 82,
      parsed: { type: "mint", info: { isInitialized: true, decimals: leg.decimals, ...(leg.tokenProgram === tokenPrograms[1] ? {
        extensions: [{ extension: "transferHook", state: { programId: null } }, { extension: "pausableConfig", state: { paused: false } }],
      } : {}) } },
    },
  });
  const clock = { owner: "Sysvar1111111111111111111111111111111111111", executable: false,
    data: { parsed: { type: "clock", info: { slot, unixTimestamp: now / 1000 } } } };
  const usdcBinary = token(input, taker, sell ? "1" : spendable);
  const xstockBinary = existing || sell ? token(output, taker, sell ? spendable : "1") : null;
  const takerBinary = nativeBalance ? snapshot(system, nativeBalance) : null;
  const parsed = new Map<string, unknown>([
    [input.ata, sell && !managed && !existing ? null : tokenRpc(input, taker, sell ? "1" : spendable)], [input.mint, mintAccount(inputMint)],
    [output.ata, existing || sell ? tokenRpc(output, taker, sell ? spendable : "1") : null], [output.mint, mintAccount(outputMint)],
    [input.makerAta, tokenRpc(input, unsafeWritable ? taker : maker, "20000000")], [output.makerAta, tokenRpc(output, maker, "5000000")],
    ...(platformFeeBps ? [[platformFeeAccount, tokenRpc(assetTo, maker, "0")] as const] : []),
    [wrapped.mint, mintAccount(wrapped)], [makerWrapped, tokenRpc(wrapped, maker, "6000000")], [clockAddress, clock],
  ]);
  const fundingLeg = { ...wrapped, ata: makerWrapped, makerAta: makerWrapped };
  function makerNative(atoms: bigint) {
    const row = token(fundingLeg, maker, String(atoms));
    const data = Buffer.from(row.data[0], "base64");
    data.writeUInt32LE(1, 109);
    data.writeBigUInt64LE(BigInt(rent165), 113);
    return snapshot(wrapped.tokenProgram, Number(atoms) + rent165, data);
  }
  const binary = new Map<string, ReturnType<typeof snapshot> | null>([
    [taker, takerBinary], [maker, snapshot(system, 10_000_000)], [gas, snapshot(system, 4_000_000)],
    [input.ata, sell && !managed && !existing ? null : usdcBinary], [input.makerAta, token(input, maker, "20000000")],
    [output.ata, xstockBinary], [output.makerAta, token(output, maker, "5000000")],
    ...(platformFeeBps ? [[platformFeeAccount, token(assetTo, maker, "0")] as const] : []),
    [makerWrapped, makerNative(BigInt(6_000_000))], [tempWrapped, null],
  ]);
  const fixtureRpc = {
    getGenesisHash: () => ({ send: async () => walletNetworks.mainnet.genesis }),
    getEpochInfo: () => ({ send: async () => ({ blockHeight: slot }) }),
    isBlockhashValid: () => ({ send: async () => ({ context: { slot }, value: true }) }),
    getMultipleAccounts: (keys: (typeof taker)[], options: { encoding: string; commitment: string }) => ({
      send: async () => ({ context: { slot }, value: keys.map(key => options.encoding === "jsonParsed" ? key === clockAddress && longWindow
        ? { ...clock, data: { parsed: { type: "clock", info: { slot, unixTimestamp: Math.floor(timestamp / 1000) } } } }
        : parsed.get(key) ?? null : key === metisTable ? altAccount(lookupKeys) :
          key === taker && options.commitment === "confirmed" && inconsistentNative ? snapshot(system, nativeBalance + 1) : binary.get(key) ?? null) }),
    }),
    getMinimumBalanceForRentExemption: (space: bigint) => ({ send: async () =>
      BigInt(space === BigInt(179) ? rent : space === BigInt(165) ? rent165 : walletRent) }),
    getFeeForMessage: (message64: string) => ({ send: async () => {
      const order = [...orderPackets.values()].find(row => Buffer.from(decodeV0Transaction(row.transaction).messageBytes).toString("base64") === message64) ?? currentOrder;
      return { context: { slot }, value: BigInt(order ? order.signatureFeeLamports + (order.prioritizationFeeLamports ?? priority) : 10_000 + priority) };
    } }),
    getSignaturesForAddress: () => ({ send: async () => final ? [{ signature: final.signatures[0], slot, confirmationStatus: "finalized", err: null }] : [] }),
    getSignatureStatuses: () => ({ send: async () => ({ value: [final ? { slot, confirmationStatus: "finalized", err: null } : null] }) }),
    getTransaction: (id: string, options: { encoding: string }) => ({ send: async () => final?.signatures[0] === id ?
      { slot, version: BigInt(0), meta: final.meta, transaction: options.encoding === "base64" ? [final.encoded, "base64"] :
        { signatures: final.signatures, message: final.message } } : null }),
    simulateTransaction: (encoded: string, opts: { accounts: { addresses: string[] } }) => ({ send: async () => {
      const currentOrder = orderPackets.get(encoded)!;
      assert.ok(currentOrder);
      const decoded = decodeV0Transaction(encoded);
      const managedPacket = !!decoded.message.addressTableLookups?.length;
      const wire = await resolveV0Transaction(decoded, managedPacket ?
        new Map([[metisTable, readLookupTable(altAccount(lookupKeys), slot)]]) : undefined);
      const funding = currentOrder.outputMint === wrapped.mint;
      simulations.push(funding ? "funding" : "investment");
      const creations = !funding && !existing;
      const from = funding ? input : assetFrom;
      const to = assetTo;
      const fee = BigInt(currentOrder.signatureFeeLamports + (currentOrder.prioritizationFeeLamports ?? priority));
      const payer = currentOrder.rentFeePayer;
      const receive = BigInt(currentOrder.outAmount) - (managedPacket ? BigInt(belowMinimum ? 50_000 : 1000) : BigInt(0)) +
        (managedPacket ? BigInt(simulatedCredit) : BigInt(0)) + finalCreditVariation + simulationVariation;
      const debit = BigInt(currentOrder.inAmount);
      const before = new Map(binary);
      if (inconsistentNative) before.set(taker, snapshot(system, nativeBalance + 1));
      const after = new Map(before);
      const cpi = (programId: string, type: string, info: Record<string, unknown>) => ({
        programId, stackHeight: 2, parsed: { type, info },
      });
      const feePayer = wire.feePayer;
      after.set(feePayer, snapshot(system, Number(before.get(feePayer)?.lamports ?? 0) - Number(fee)));
      const inputBefore = Buffer.from(before.get(from.ata)!.data[0], "base64").readBigUInt64LE(64);
      after.set(from.ata, token(from, taker, String(inputBefore - debit)));
      const poolInput = Buffer.from(before.get(from.makerAta)!.data[0], "base64").readBigUInt64LE(64);
      after.set(from.makerAta, token(from, maker, String(poolInput + debit)));
      const innerInstructions = [];
      const transfer = (leg: typeof input | typeof output, source: string, destination: string, authority: string, amount: bigint) =>
        leg.tokenProgram === tokenPrograms[0] ? cpi(leg.tokenProgram, "transfer", { source, destination, authority, amount: String(amount) }) :
          cpi(leg.tokenProgram, "transferChecked", { source, destination, authority, mint: leg.mint,
            tokenAmount: { amount: String(amount), decimals: leg.decimals } });
      const fill = [transfer(from, from.ata, from.makerAta, taker, debit)];
      if (funding) {
        after.set(taker, snapshot(system, activeNativeBalance + Number(receive)));
        if (unwrap) after.set(makerWrapped, makerNative(BigInt(6_000_000) - receive));
        else after.set(maker, snapshot(system, 10_000_000 - Number(fee + receive)));
        if (unwrap) fill.push(cpi(system, "createAccount", { source: maker, newAccount: tempWrapped, owner: wrapped.tokenProgram, space: 165, lamports: rent165 }),
          cpi(wrapped.tokenProgram, "initializeAccount3", { account: tempWrapped, mint: wrapped.mint, owner: maker }),
          cpi(wrapped.tokenProgram, "transfer", { source: makerWrapped, destination: tempWrapped, authority: maker, amount: String(receive) }),
          cpi(wrapped.tokenProgram, "closeAccount", { account: tempWrapped, destination: rejectFundingCpi ? gas : maker, owner: maker }));
        fill.push(cpi(system, "transfer", { source: maker, destination: taker, lamports: receive }));
      } else {
        if (creations && payer) {
          const payerBefore = after.get(payer)?.lamports ?? BigInt(0);
          after.set(payer, snapshot(system, Number(payerBefore) - rent));
          innerInstructions.push({ index: managedPacket ? 0 : 2, instructions: [
            cpi(output.tokenProgram, "getAccountDataSize", { mint: output.mint }),
            cpi(system, "createAccount", { source: payer, newAccount: output.ata, owner: output.tokenProgram, space: 179, lamports: rent }),
            cpi(output.tokenProgram, "initializeImmutableOwner", { account: output.ata }),
            cpi(output.tokenProgram, "initializeAccount3", { account: output.ata, mint: output.mint, owner: taker }),
          ] });
        }
        const initialDestination = before.get(to.ata);
        const destinationBefore = initialDestination ? Buffer.from(initialDestination.data[0], "base64").readBigUInt64LE(64) : BigInt(0);
        const poolOutput = Buffer.from(before.get(to.makerAta)!.data[0], "base64").readBigUInt64LE(64);
        const platformFee = managedPacket && platformFeeBps ? receive * BigInt(platformFeeBps) / BigInt(10_000) : BigInt(0);
        after.set(to.ata, token(to, taker, String(receive + destinationBefore - platformFee)));
        after.set(to.makerAta, token(to, maker, String(poolOutput - receive)));
        fill.push(transfer(to, to.makerAta, to.ata, maker, receive));
        if (platformFee) {
          const feeBefore = before.get(platformFeeAccount);
          const feeAtoms = feeBefore ? Buffer.from(feeBefore.data[0], "base64").readBigUInt64LE(64) : BigInt(0);
          after.set(platformFeeAccount, token(to, maker, String(feeAtoms + platformFee)));
          fill.push(transfer(to, to.ata, platformFeeAccount, taker, platformFee));
        }
      }
      if (managedPacket) {
        fill.unshift({ programId: liquidityProgram, stackHeight: 2, parsed: { type: "syntheticSwap", info: {} } });
        if (dangerousCpi) fill.push(cpi(input.tokenProgram, "approve", { source: input.ata, owner: taker, delegate: maker }));
        if (nativeExtras) fill.push(cpi(system, "transfer", { source: taker, destination: maker, lamports: 1 }));
        if (simulationMismatch) after.set(taker, snapshot(system, Number(after.get(taker)?.lamports ?? 0) - 1));
      }
      innerInstructions.push({ index: managedPacket ? creations ? 1 : 0 : creations ? 3 : 2, instructions: fill });
      const tokenBalances = (accounts: typeof before) => wire.accounts.flatMap(({ address: account }, accountIndex) => {
        const row = accounts.get(account);
        if (!row || row.owner === system) return [];
        const trade = account === platformFeeAccount ? assetTo : row.owner === tokenPrograms[1] ? output : account === makerWrapped ? fundingLeg : input;
        return [{ accountIndex, mint: trade.mint, programId: trade.tokenProgram,
          owner: account === input.ata || account === output.ata ? taker : maker,
          uiTokenAmount: { amount: String(Buffer.from(row.data[0], "base64").readBigUInt64LE(64)), decimals: trade.decimals } }];
      });
      return { context: { slot }, value: { err: null, unitsConsumed: BigInt(22_000), fee, innerInstructions,
        ...(managedPacket ? { loadedAddresses: wire.loadedAddresses } : {}),
        accounts: opts.accounts.addresses.map(key => after.get(key) ?? null),
        preBalances: wire.accounts.map(({ address: key }) => before.get(key)?.lamports ?? BigInt(0)),
        postBalances: wire.accounts.map(({ address: key }) => after.get(key)?.lamports ?? BigInt(0)),
        preTokenBalances: tokenBalances(before), postTokenBalances: tokenBalances(after),
      } };
    } }),
  };
  const rpc = fixtureRpc as unknown as ReturnType<typeof createSolanaRpc>;
  const config = {
    environment: "gecko-mainnet", network: "mainnet", wallet: taker, ownerId: "did:privy:fixture",
    appId: "fixture", appSecret: "synthetic", rpcUrl: "https://rpc.example.invalid", capabilities: { balances: true, orders: true, approval: true, reservations: true, signing: true, execution: true },
    authorizationFrom: now - 1000, authorizationUntil: longWindow ? now + 120_000 : expiry,
    executionPolicy,
  } as Parameters<typeof createCanaryReader>[0];
  const makeReader = (held: Parameters<typeof createCanaryReader>[1]) => createCanaryReader(config, held, {
    rpc, now: () => timestamp,
    verify: async () => ({ userId: config.ownerId, sessionId, expiresAt: (config.authorizationUntil + 60_000) / 1000 }),
    associated: async () => [taker],
    orderGet: async (request, withTaker, only, context) => {
      const funding = request.outputMint === wrapped.mint;
      const selectedSlippage = typeof only === "object" ? only.slippageBps : undefined;
      const excludes = typeof only === "object" ? only.excludeRouter : undefined;
      calls.push({ atoms: request.inputAtoms, only, taker: withTaker, funding });
      if (calls.length > requestCapacity) return { kind: "rate-limited", status: 429, retryAt: timestamp + 60_000 };
      if (context?.optional && throttleSuggestion && request.inputAtoms === "9000000") {
        return { kind: "rate-limited", status: 429, retryAt: timestamp + 50_000 };
      }
      if (withTaker && !funding && transient.length) {
        const failure = transient.shift();
        if (failure === "no-route") return { kind: "response", status: 400, body: { error: "No routes found" } };
        if (failure === "rfq-build") return { kind: "response", status: 400, body: { router: "jupiterz", errorCode: 3, transaction: "" } };
        if (failure === "invalid-request") return { kind: "response", status: 400, body: { error: "Invalid input mint" } };
        if (failure === "quote-only") return { kind: "response", status: 200, body: { ...raw, router: "dflow", transaction: null } };
        if (failure === "balance") return { kind: "response", status: 200, body: { ...raw, errorCode: 1, transaction: "" } };
        if (failure === "expired") {
          const old = decodeV0Transaction(rfqPacket({ existing, inputAtoms: request.inputAtoms }));
          return { kind: "response", status: 200, body: { ...raw, ...request,
            inAmount: request.inputAtoms, requestId: "expired-order-fixture", priceImpact: 0, rentFeeLamports: existing ? 0 : raw.rentFeeLamports,
            rentFeePayer: existing ? null : raw.rentFeePayer, expireAt: new Date(timestamp - 1000).toISOString(),
            transaction: packet({ ...old.message, lifetimeToken: key(90) }) } };
        }
      }
      if (stale) timestamp = expiry;
      if (rejectPurchase && withTaker && !funding) return { kind: "provider-failure", status: 503 };
      if (def === "rate-limit") return { kind: "rate-limited", status: 429 };
      if (request.inputMint === wrapped.mint) return { kind: "response", status: 200, body: {
        ...raw, ...request, router: "metis", expireAt: new Date((longWindow ? timestamp : now) + 15_000).toISOString(),
        inAmount: request.inputAtoms, outAmount: "23393", otherAmountThreshold: "23300", slippageBps: 50,
        priceImpact: 0, taker: null, transaction: null, ...valuationOverride,
      } };
      if (stressRequests && funding && (withTaker ? !pinsJupiterz(only) : selectedSlippage === undefined)) {
        return { kind: "response", status: 200, body: {
          ...raw, ...request, transaction: withTaker ? "" : null, taker: withTaker ? taker : null,
          router: "metis", inAmount: request.inputAtoms, outAmount: "3700000", otherAmountThreshold: "3506860",
          slippageBps: selectedSlippage ?? 522, expireAt: null, priceImpact: 0,
        } };
      }
      if (managed && (reduceUnavailable || avoidSponsoredFallback) && withTaker && !funding && excludes && excludes !== "jupiterz") {
        return { kind: "response", status: 400, body: {} };
      }
      if (managed && withTaker && !funding && (!excludes || excludes === "jupiterz") &&
          !(fallbackOutput !== undefined && (only === "jupiterz" || excludes === "jupiterz"))) {
        const [input, output] = [assetFrom, assetTo];
        const aggregator = address(managedRouter === "okx" ? "proVF4pMXVaYqmy4NjniPh4pqKNfMmsihgd4wdkCX3u" :
          managedRouter === "dflow" ? "DF1ow4tspfHX9JwWJsAb9epbkA8hmpSEAtxXy1V27QBH" : JUPITER_SWAP_PROGRAM);
        const signers = metisSponsor ? [gas, taker] : [taker];
        if (unknownSigner) signers.push(key(111));
        const authority = key(62);
        const staticAccounts = [...signers, aggregator, system, ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
          input.mint, output.mint, address(input.tokenProgram), address(output.tokenProgram), event, liquidityProgram,
          ...(sharedRoute ? [authority] : [])];
        const ix = (account: typeof taker) => staticAccounts.indexOf(account);
        const takerIndex = signers.indexOf(taker);
        const sourceIndex = staticAccounts.length;
        const outputIndex = sourceIndex + 1;
        const slippageBps = selectedSlippage ?? metisSlippage;
        const data = Buffer.alloc((managedRouter === "okx" ? 38 : sharedRoute ? 35 : 34) + (split ? 15 : 5));
        const offset = managedRouter === "okx" ? 16 : sharedRoute ? 9 : 8;
        const vectorOffset = managedRouter === "okx" ? 34 : offset + 22;
        data.set(Buffer.from(aggregator === JUPITER_SWAP_PROGRAM ? sharedRoute ? "d19853937cfed8e9" : "bb64facc31c4af14" : "f8c69e91e17587c8", "hex"));
        data.writeBigUInt64LE(BigInt(request.inputAtoms), offset);
        data.writeBigUInt64LE(BigInt(quotedOutput), offset + 8);
        data.writeUInt16LE(withheldMinimum ? slippageBps + 1 : slippageBps, offset + 16);
        data.writeUInt16LE(platformFeeBps ?? 0, offset + 18);
        data.writeUInt16LE(0, offset + 20);
        data.writeUInt32LE(split ? 3 : 1, vectorOffset);
        // Synthetic liquidity route bodies. The validator delegates their decoding to the router.
        const routePlan = [
          { swapInfo: { label: "Orca Whirlpool", inputMint: input.mint, outputMint: split ? intermediateMint : output.mint }, bps: split ? 6500 : 10000 },
          ...(split ? [
            { swapInfo: { label: "DEX missing from DeBro registry", inputMint: intermediateMint, outputMint: output.mint }, bps: 6500 },
            { swapInfo: { label: "Meteora DLMM", inputMint: input.mint, outputMint: output.mint }, bps: 3500 },
          ] : []),
        ];
        const routeAccounts = sharedRoute ?
          [ix(authority), takerIndex, sourceIndex, sourceIndex + 2, sourceIndex + 3, outputIndex,
            ix(input.mint), ix(output.mint), ix(address(input.tokenProgram)), ix(address(output.tokenProgram)), ix(event), ix(aggregator)] :
          managedRouter === "okx" ?
          [takerIndex, sourceIndex, outputIndex, ix(input.mint), ix(output.mint), ix(event), ix(aggregator)] :
          [takerIndex, sourceIndex, outputIndex, ix(input.mint), ix(output.mint), ix(address(input.tokenProgram)),
            ix(address(output.tokenProgram)), ix(aggregator), ix(event), ix(aggregator)];
        const feePayer = signers[0];
        const rentPayer = existing ? null : metisSetup ? taker : feePayer;
        const transaction = packet({ ...baseMessage,
          lifetimeToken: managedOrderRevision ? key(70 + managedOrderRevision) : baseMessage.lifetimeToken,
          header: { numSignerAccounts: signers.length, numReadonlySignerAccounts: 0, numReadonlyNonSignerAccounts: sharedRoute ? 10 : 9 },
          staticAccounts, addressTableLookups: [{ lookupTableAddress: metisTable,
            writableIndexes: [...(metisOutputReadonly ? [0, 2, 3] : [0, 1, 2, 3]), ...(platformFeeBps ? [4] : [])],
            readonlyIndexes: metisOutputReadonly ? [1] : [] }],
          instructions: [
            ...(!existing ? [{ programAddressIndex: ix(ASSOCIATED_TOKEN_PROGRAM_ADDRESS),
              accountIndices: [signers.indexOf(rentPayer!), outputIndex, takerIndex, ix(output.mint), ix(system), ix(address(output.tokenProgram))], data: Uint8Array.of(1) }] : []),
            { programAddressIndex: ix(aggregator), accountIndices: [...routeAccounts, sourceIndex + 2, sourceIndex + 3,
              ...(platformFeeBps ? [sourceIndex + 4] : []), ix(liquidityProgram)], data },
          ],
        });
        const body = { ...raw, ...request, router: managedRouter, maker: null, priceImpact: -0.1, slippageBps,
          inAmount: request.inputAtoms, requestId: `synthetic-managed-${sell ? "sell" : "buy"}-${managedOrderRevision}`, transaction, transactionVersion: returnedVersion,
          expireAt: null, lastValidBlockHeight: String(slot + BigInt(10)), gasless: metisSponsor,
          signatureFeePayer: feePayer, prioritizationFeePayer: null, prioritizationFeeLamports: 0,
          signatureFeeLamports: 5000 * signers.length, rentFeePayer: rentPayer, rentFeeLamports: rentPayer ? rent165 : 0,
          outAmount: quotedOutput, otherAmountThreshold: String(BigInt(quotedOutput) * BigInt(10_000 - slippageBps) / BigInt(10_000)), routePlan,
          ...(platformFeeBps === undefined ? {} : { feeBps: platformFeeBps, feeMint: assetTo.mint,
            platformFee: { feeBps: platformFeeBps, feeMint: assetTo.mint } }) };
        currentOrder = body;
        orderPackets.set(body.transaction, body);
        return { kind: "response", status: 200, body };
      }
      if (!managed && !funding && !sell && withTaker && ((!excludes && def === "metis") || reducedOnlyMetis && request.inputAtoms !== spendable)) {
        if (excludes) return { kind: "response", status: 400, body: { error: "private raw provider failure" } };
        const aggregator = address("JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4");
        const signers = metisSponsor ? [gas, taker] : [taker];
        const staticAccounts = [...signers, aggregator, system, ASSOCIATED_TOKEN_PROGRAM_ADDRESS, output.mint, address(output.tokenProgram)];
        const [sourceIndex, outputIndex] = [staticAccounts.length, staticAccounts.length + 1];
        const transaction = packet({ ...baseMessage,
          header: { numSignerAccounts: signers.length, numReadonlySignerAccounts: 0, numReadonlyNonSignerAccounts: 5 },
          staticAccounts,
          addressTableLookups: [{ lookupTableAddress: metisTable, writableIndexes: metisOutputReadonly ? [0] : [0, 1],
            readonlyIndexes: metisOutputReadonly ? [1] : [] }],
          instructions: [
            ...(metisSetup ? [{ programAddressIndex: staticAccounts.indexOf(ASSOCIATED_TOKEN_PROGRAM_ADDRESS),
              accountIndices: [0, outputIndex, signers.indexOf(taker), staticAccounts.indexOf(output.mint),
                staticAccounts.indexOf(system), staticAccounts.indexOf(address(output.tokenProgram))], data: Uint8Array.of(1) }] : []),
            { programAddressIndex: staticAccounts.indexOf(aggregator), accountIndices: [sourceIndex, outputIndex],
              data: Uint8Array.of(255) },
            ...(metisTransfer ? [{ programAddressIndex: staticAccounts.indexOf(system), accountIndices: [0, outputIndex],
              data: Uint8Array.of(2, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0) }] : []),
          ],
        });
        return { kind: "response", status: 200, body: {
          ...raw, ...request, router: "metis", expireAt: null, lastValidBlockHeight: String(slot + BigInt(10)),
          maker: null, gasless: metisSponsor, signatureFeePayer: signers[0], prioritizationFeePayer: null,
          signatureFeeLamports: signers.length * 5000, prioritizationFeeLamports: 0, rentFeePayer: metisSetup ? signers[0] : null,
          rentFeeLamports: metisSetup ? rent165 : 0, priceImpact: 0, slippageBps: selectedSlippage ?? metisSlippage, requestId: "metis-fixture",
          inAmount: request.inputAtoms, outAmount: amountOut, otherAmountThreshold: "2772000", transaction,
        } };
      }
      if (rejectFirst && request.inputAtoms === "9850000" || reduceUnavailable && !funding && request.inputAtoms !== spendable) {
        return { kind: "response", status: 400, body: { error: "private raw provider failure" } };
      }
      const outputAtoms = funding ? String(badFunding && withTaker ? 1_750_000 : BigInt(request.inputAtoms) * BigInt(15)) :
        fallbackOutput !== undefined && only === "jupiterz" ? fallbackOutput :
        worseSponsoredFallback && excludes ? "2600000" : quotedOutput;
      if (!withTaker) return { kind: "response", status: 200, body: {
        ...raw, ...request, inAmount: request.inputAtoms, outAmount: outputAtoms, otherAmountThreshold: outputAtoms,
        taker: null, transaction: null, priceImpact: 0,
      } };
      const takerPaysRent = !existing && sponsorship === "taker" &&
        !(alternativeSponsorship && request.inputAtoms === "9000000") && !(reducedSponsored && request.inputAtoms !== spendable);
      let transaction = funding ? nativeFundingPacket(request.inputAtoms, outputAtoms, unwrap) :
        rfqPacket({ takerPaysRent, existing, inputAtoms: request.inputAtoms, outputAtoms });
      if (unknownInstruction && !funding) {
        const decoded = decodeV0Transaction(transaction);
        const { message } = decoded;
        transaction = packet({ ...message, instructions: [...message.instructions,
          { programAddressIndex: message.staticAccounts.indexOf(system), data: Uint8Array.of(255) }] });
      }
      if (sell) {
        const decoded = decodeV0Transaction(transaction);
        const { message } = decoded;
        const [first, second] = message.instructions;
        const fill = message.instructions.at(-1)!;
        const [takerIndex, makerIndex, from, fromMaker, to, toMaker, fromMint, fromProgram, toMint, toProgram, systemIndex] = fill.accountIndices!;
        const creates = existing ? [] : [{ ...message.instructions[2],
          accountIndices: [takerIndex, from, takerIndex, fromMint, systemIndex, fromProgram] }];
        const swap = { ...fill, accountIndices: [takerIndex, makerIndex, to, toMaker, from, fromMaker, toMint, toProgram, fromMint, fromProgram, systemIndex] };
        transaction = packet({ ...message, instructions: [first, second, ...creates, swap] });
      }
      const signers = !funding && !existing && !takerPaysRent ? 3 : 2;
      const response = { ...raw, ...request, requestId: funding ? "planning-funding-fixture" : "planning-investment-fixture", priceImpact: 0, transaction,
        inAmount: request.inputAtoms, outAmount: outputAtoms, otherAmountThreshold: outputAtoms, feeBps: funding ? 2 : 119,
        ...(platformFeeBps === undefined ? {} : { platformFee: { feeMint: request.inputMint, feeBps: platformFeeBps } }),
        signatureFeeLamports: signers * 5000, rentFeeLamports: funding || existing ? 0 : rent165,
        rentFeePayer: funding || existing ? null : takerPaysRent ? taker : gas,
      };
      currentOrder = response;
      orderPackets.set(response.transaction, response);
      return { kind: "response", body: { ...response, ...(missingFee ? { signatureFeeLamports: null } : {}),
        router: pinsJupiterz(only) || excludes === def || funding ? "jupiterz" : def }, status: 200 };
    },
  });
  const reader = makeReader(async () => "0");
  return { calls, simulations, config, rpc, makeReader, rejectPurchase: (reject: boolean) => { rejectPurchase = reject; }, now: () => timestamp, advance: (ms: number) => { timestamp += ms; },
    setSimulationVariation: (variation: bigint) => { simulationVariation = variation; },
    changeSession: () => { sessionId = "different-fixture-session"; },
    replaceManagedOrder: () => { managedOrderRevision++; },
    planTicket: (atoms: string) => reader.planTicket("fixture-token", taker, sell ? "sell" : "buy", atoms),
    run: (atoms = spendable, alternative?: string) => reader.planInvestment("fixture-token", taker, sell ? "sell" : "buy", atoms, alternative),
    async land(unsigned: string, signed: string, variation = BigInt(0), updateWallet = false, debitVariation = BigInt(0)) {
      const original = decodeV0Transaction(unsigned);
      const raw = orderPackets.get(unsigned)!;
      const managedPacket = !!original.message.addressTableLookups?.length;
      const wire = await resolveV0Transaction(original, managedPacket ? new Map([[metisTable, readLookupTable(altAccount(lookupKeys), slot)]]) : undefined);
      const packet = Buffer.from(signed, "base64");
      if (wire.feePayer === maker) sign(null, original.messageBytes, fixtureKey(3)).copy(packet, 1);
      const encoded = packet.toString("base64");
      const signatures = decodeV0Transaction(encoded).slots.map(bytes => getBase58Decoder().decode(bytes));
      finalCreditVariation = variation;
      const { value: meta } = await fixtureRpc.simulateTransaction(unsigned, { accounts: { addresses: [] } }).send();
      finalCreditVariation = BigInt(0);
      if (debitVariation !== BigInt(0)) {
        // Corrupt the finalized debit by one atom while keeping the packet and
        // signature intact, so only the settlement economics can reject it.
        const index = wire.accounts.findIndex(row => row.address === assetFrom.ata);
        const post = meta.postTokenBalances.find((row: { accountIndex: number }) => row.accountIndex === index);
        assert.ok(post);
        post.uiTokenAmount.amount = String(BigInt(post.uiTokenAmount.amount) + debitVariation);
      }
      final = { encoded, signatures, meta, message: { accountKeys: wire.accounts.map(row => ({ ...row, pubkey: row.address })) } };
      if (updateWallet) {
        const inputIndex = wire.accounts.findIndex(row => row.address === input.ata);
        const sourceBalance = meta.postTokenBalances.find(row => row.accountIndex === inputIndex)?.uiTokenAmount.amount;
        assert.ok(sourceBalance);
        binary.set(input.ata, token(input, taker, sourceBalance));
        parsed.set(input.ata, tokenRpc(input, taker, sourceBalance));
        activeNativeBalance = Number(meta.postBalances[wire.signers.indexOf(taker)]);
        binary.set(taker, snapshot(system, activeNativeBalance));
        assert.equal(raw.outputMint, wrapped.mint);
      }
      return signatures[0];
    } };
}

test("planning keeps the verified JupiterZ baseline for a zero-balance wallet and existing output accounts", async () => {
  for (const fixture of [
    planningFixture({ sponsorship: "jupiter" }),
    planningFixture({ existing: true }),
  ]) {
    const plan = await fixture.run();
    assert.equal(plan.kind, "direct-sponsored", JSON.stringify(plan));
    assert.equal(plan.eligibleForExecution, false);
    assert.equal(plan.investment.verification, "simulated");
    assert.equal(plan.investment.costs.nativeRequiredLamports, "0");
    assert.equal(plan.investment.costs.residualLamports, "0");
    assert.equal(plan.terms.tradingFee.rateBps, 119);
    assert.equal(plan.terms.tradingFee.totalAtoms, null);
    assert.equal(fixture.calls.length, 1);
  }
});

test("executable planning accepts JupiterZ input-mint platform fees with managed RPC available", async () => {
  const fixture = planningFixture({ existing: true, nativeBalance: 3_000_000, platformFeeBps: 10 });
  // prepareExecutionOrder uses the real planner, which supplies managedRpc for every router.
  const order = await fixture.makeReader(async () => "0")
    .prepareExecutionOrder("fixture-token", taker, "buy", "10000000",
      { ...proposedInvestmentPolicy, approved: true });
  assert.equal(order.profile, "jupiterz-investment-v0");
  assert.equal(order.execution.verified.candidate.router, "jupiterz");
  assert.ok(fixture.simulations.includes("investment"));
});

test("takes the actual rent from independent evidence and skips funding when existing native balance suffices", async () => {
  const fixture = planningFixture({ def: "metis", nativeBalance: 2_209_800 });
  const plan = await fixture.run();
  assert.equal(plan.kind, "direct-user-funded", JSON.stringify(plan));
  assert.equal(plan.investment.costs.setup.payer, "taker");
  assert.equal(plan.investment.costs.setup.lamports, "1559560");
  assert.equal(plan.investment.costs.reportedSetupLamports, "1488440");
  assert.equal(plan.investment.costs.residualLamports, "650240");
  assert.deepEqual(fixture.calls.map(call => call.only), [undefined, { excludeRouter: "metis" }, undefined, { excludeRouters: ["metis", "jupiterz"] }]);
  assert.deepEqual(fixture.calls.find(call => !call.taker), { atoms: "1559560", only: undefined, taker: false, funding: false });
  assert.equal(plan.attempts[0].result, "rejected");
  assert.equal(plan.terms.valuationSource, "sol-usdc-indicative-quote");
  assert.deepEqual(plan.terms.userNativeCostUsdcAtoms, { numerator: String(BigInt(1_559_560) * BigInt(23_300)), denominator: "1559560" });
  assert.deepEqual(plan.terms.additionalNetworkFundingUsdcAtoms, { numerator: "0", denominator: "1" });
  assert.deepEqual(plan.terms.additionalNetworkCostUsdcAtoms, { numerator: "0", denominator: "1" });
  assert.equal(plan.expiresAt, now + 15_000);
  assert.equal(plan.terms.usdcAmountAtoms, plan.totalUsdcBudgetAtoms);
});

test("direct plans leave valuation unavailable for expired, wrong-intent, or inconsistent quote references", async () => {
  for (const valuationOverride of [
    { expireAt: new Date(now).toISOString() }, { inputMint: input.mint }, { inAmount: "1" },
    { slippageBps: 101 }, { otherAmountThreshold: "100" }, { router: null },
    { transaction: "private-provider-packet" },
  ]) {
    const plan = await planningFixture({ nativeBalance: 3_000_000, valuationOverride }).run();
    assert.equal(plan.kind, "direct-user-funded");
    assert.equal(plan.terms.valuationSource, null);
    assert.equal(plan.terms.userNativeCostUsdcAtoms, null);
    assert.equal(plan.attempts.at(-1)?.result, "rejected");
  }
});

test("general planning discloses a price impact that the temporary canary limit rejects", async () => {
  const override = { priceImpact: 1.51 };
  // Warm the shared reader/cache with the permissive general request first.
  const fixture = planningFixture({ nativeBalance: 3_000_000, valuationOverride: override });
  const general = await fixture.run();
  assert.equal(general.kind, "direct-user-funded");
  assert.equal(general.terms.valuationSource, "sol-usdc-indicative-quote");
  // The same observation under the temporary canary limit is not usable as
  // valuation evidence, and the rejection reports the exact observed/allowed values.
  const ticket = await fixture.planTicket("10000000");
  assert.equal(ticket.terms?.costs.additional, null, JSON.stringify(ticket));
});

test("Metis observations can check ALT privileges, setup and signer metadata without treating the route as safe", async () => {
  for (const [settings, diagnostic] of [
    [{ existing: true }, "unverified-managed-entrypoint"],
    [{ metisSetup: true, metisSponsor: true }, "unverified-managed-entrypoint"],
    [{ metisOutputReadonly: true }, "unverified-managed-entrypoint"],
    [{ metisTransfer: true }, "unverified-managed-entrypoint"],
    [{ metisSlippage: 101 }, "policy_slippage"],
  ] as const) {
    const fixture = planningFixture({ def: "metis", nativeBalance: 3_000_000, ...settings });
    const plan = await fixture.run();
    const attempt = plan.attempts[0];
    assert.equal(attempt.router, "metis");
    assert.equal(attempt.diagnostic?.profileReason ?? attempt.diagnostic?.reason ?? attempt.diagnostic?.code, diagnostic);
    assert.equal(plan.kind, "existing" in settings ? "direct-sponsored" : "direct-user-funded", JSON.stringify({ settings, plan }));
    assert.deepEqual(fixture.simulations, ["investment"]);
    if ("metisSlippage" in settings) {
      // A slippage rejection only excludes that router; the retry keeps Auto
      // (no slippage parameter) and can still find an independently verified route.
      assert.ok(fixture.calls.some(call => typeof call.only === "object" && call.only?.excludeRouter === "metis"));
      assert.ok(fixture.calls.every(call => call.only === undefined || typeof call.only !== "object" || !("slippageBps" in call.only)));
    }
  }
});

test("synthetic managed routes bind ExactIn amounts, ALT privileges, fees, actual rent and non-RFQ output", async () => {
  for (const settings of [
    { nativeBalance: 3_000_000, metisSlippage: 50 },
    { metisSponsor: true, existing: true, split: true, sharedRoute: true },
    { metisSponsor: true, nativeBalance: 3_000_000, metisSetup: true },
    { managedRouter: "okx", nativeBalance: 3_000_000, existing: true },
    { managedRouter: "future-router", nativeBalance: 3_000_000, existing: true },
  ] as const) {
    const fixture = planningFixture({ managed: true, avoidSponsoredFallback: true, ...settings });
    const plan = await fixture.run();
    assert.ok(plan.kind === "direct-user-funded" || plan.kind === "direct-sponsored", JSON.stringify({ settings, plan }));
    assert.equal(plan.investment.router, "managedRouter" in settings ? settings.managedRouter === "okx" ? "okx" : "unknown" : "metis");
    assert.equal(plan.investment.profile, "managed-swap-v0");
    assert.equal(plan.investment.simulatedOutputAtoms, "2799000");
    assert.equal(plan.investment.route.length, "split" in settings ? 3 : 1);
    assert.equal(plan.investment.costs.setup.lamports, "existing" in settings ? "0" : "1559560");
    assert.equal(plan.investment.costs.reportedSetupLamports, "existing" in settings ? "0" : "1488440");
    assert.equal(plan.investment.costs.sponsorship, "metisSetup" in settings ? "partially-sponsored" :
      "metisSponsor" in settings ? "fully-sponsored" : "user-funded");
    assert.equal(fixture.calls[0].only, undefined);
    if ("metisSlippage" in settings) {
      // Automatic slippage is never widened by a fallback request.
      assert.equal(plan.investment.requestedSlippageBps, null);
      assert.equal(plan.investment.returnedSlippageBps, 50);
      assert.equal(plan.investment.minimumOutputAtoms, "2786000");
      assert.ok(fixture.calls.every(call => call.only === undefined ||
        typeof call.only === "object" && !("slippageBps" in call.only)));
    }
  }
});

test("synthetic managed routes fail closed on unsafe permissions, costs, versions and inconsistent evidence", async () => {
  for (const [settings, reason] of [
    [{ withheldMinimum: true }, "unverified-managed-swap-bounds"],
    [{ metisOutputReadonly: true, existing: true }, "unexpected-managed-route-accounts"],
    [{ unknownSigner: true }, "unsupported-additional-signer-or-rent-payer"],
    [{ unsafeWritable: true }, "unexpected-writable-accounts"],
    [{ dangerousCpi: true }, "unexpected-wallet-cpi"],
    [{ nativeExtras: true }, "unexpected-wallet-cpi"],
    [{ simulationMismatch: true }, "lamport-snapshot-mismatch"],
    [{ belowMinimum: true }, "unexpected-managed-swap-effects"],
    [{ returnedVersion: 1 }, "unsupported-transaction-version"],
    [{ managedRouter: "dflow" }, "managed-exact-input-unestablished"],
  ] as const) {
    const plan = await planningFixture({ managed: true, nativeBalance: 3_000_000, ...settings }).run();
    assert.equal(plan.attempts[0].diagnostic?.reason, reason, JSON.stringify({ settings, plan }));
  }
});

test("synthetic sponsored funding is debited from the original budget before a conditional managed buy", async () => {
  const fixture = planningFixture({ managed: true, reduceUnavailable: true });
  const plan = await fixture.run();
  assert.equal(plan.kind, "funding-required", JSON.stringify(plan));
  assert.equal(plan.funding.router, "jupiterz");
  assert.equal(plan.investment.router, "metis");
  assert.equal(plan.investment.verification, "conditional");
  assert.equal(plan.investment.costs.signature.lamports, "5000");
  assert.equal(BigInt(plan.funding.inputAtoms) + BigInt(plan.investment.inputAtoms), BigInt(plan.totalUsdcBudgetAtoms));
  assert.equal(fixture.calls.find(call => call.funding && call.taker)?.only, undefined);
});

test("automatic slippage violations retry other routers without adding a slippage parameter", async () => {
  const fixture = planningFixture({ managed: true, reduceUnavailable: true, metisSlippage: 522, stressRequests: true });
  const plan = await fixture.run(undefined, "9000000");
  assert.equal(plan.kind, "unavailable", JSON.stringify(plan));
  assert.equal(plan.attempts[0].diagnostic?.code, "policy_slippage");
  assert.ok(fixture.calls.every(call => call.only === undefined ||
    typeof call.only === "object" && !("slippageBps" in call.only)));
});

test("zero-native wallet declines a funded plan when only unsupported Metis quotes the reduced budget", async () => {
  const fixture = planningFixture({ reducedOnlyMetis: true, metisSetup: true });
  const plan = await fixture.run();
  assert.equal(plan.kind, "unavailable");
  assert.equal(plan.reason, "investment-requote-unavailable");
  assert.ok(fixture.calls.some(call => call.atoms === "9849733"));
  assert.deepEqual(fixture.simulations, ["funding"]);
  assert.ok(plan.attempts.some(attempt => attempt.stage === "requote" && attempt.router === "metis" &&
    attempt.result === "rejected"));
});

test("verifies a sponsored temporary-account funding conversion and requotes with the remaining budget", async () => {
  const fixture = planningFixture();
  const plan = await fixture.run();
  assert.equal(plan.kind, "funding-required", JSON.stringify(plan));
  assert.equal(plan.funding.verification, "simulated");
  assert.equal(plan.funding.nativeOutput, true);
  assert.equal(plan.funding.costs.temporaryFunding.lamports, "1488440");
  assert.equal(plan.funding.costs.temporaryFunding.payer, "market-maker");
  assert.deepEqual(plan.funding.costs.temporaryFunding, plan.funding.costs.temporaryRefund);
  assert.equal(plan.funding.costs.netNativeConsumptionLamports, "0");
  assert.equal(plan.investment.verification, "conditional");
  assert.equal(plan.investment.balanceEffectCommitment, null);
  assert.ok(plan.funding.balanceEffectCommitment);
  assert.equal(plan.investment.eligibleForExecution, false);
  assert.equal(plan.investment.costs.additionalLamports, "2209800");
  assert.equal(plan.marginLamports, "44196");
  assert.ok(BigInt(plan.funding.minimumOutputAtoms) >= BigInt(2_253_996));
  assert.equal(BigInt(plan.funding.inputAtoms) + BigInt(plan.investment.inputAtoms), BigInt(plan.totalUsdcBudgetAtoms));
  assert.deepEqual(plan.terms.additionalNetworkFundingUsdcAtoms, { numerator: plan.funding.inputAtoms, denominator: "1" });
  assert.equal(plan.terms.valuationSource, "simulated-funding-order");
  assert.deepEqual(fixture.simulations, ["funding"]);
  assert.equal(fixture.calls.length, 6);
});

test("a sponsored reduced order can drop the conversion after reevaluating the route requirements", async () => {
  const fixture = planningFixture({ reducedSponsored: true });
  const plan = await fixture.run();
  assert.equal(plan.kind, "direct-sponsored");
  assert.equal(plan.totalUsdcBudgetAtoms, "10000000");
  assert.equal(plan.investment.inputAtoms, "9849733");
  assert.equal(plan.investment.costs.setup.payer, "jupiter");
  assert.equal(plan.terms.fundingConversionRequired, false);
  assert.deepEqual(plan.terms.additionalNetworkFundingUsdcAtoms, { numerator: "0", denominator: "1" });
  assert.deepEqual(fixture.simulations, ["funding", "investment"]);
});

test("supports a direct native funding transfer and preserves a valid native account residual", async () => {
  const plan = await planningFixture({ unwrap: false, nativeBalance: 1_600_000 }).run();
  assert.equal(plan.kind, "funding-required", JSON.stringify(plan));
  assert.equal(plan.funding.costs.temporaryFunding.lamports, "0");
  assert.equal(plan.investment.costs.additionalLamports, "609800");
  assert.ok(BigInt(plan.projectedResidualLamports) >= BigInt(650_240));
});

test("a user-funded order permits one bounded sponsorship comparison", async () => {
  const fixture = planningFixture({ nativeBalance: 3_000_000 });
  const plan = await fixture.run();
  assert.equal(plan.kind, "direct-user-funded", JSON.stringify(plan));
  assert.equal(plan.investment.minimumOutputAtoms, amountOut);
  assert.deepEqual(fixture.calls.filter(call => call.taker).map(call => call.only), [undefined, { excludeRouter: "jupiterz" }]);
  assert.deepEqual(fixture.simulations, ["investment"]);
  const sponsored = await planningFixture({ managed: true, existing: true, nativeBalance: 3_000_000 }).run();
  assert.equal(sponsored.kind, "direct-sponsored");
  assert.equal(sponsored.investment.profile, "jupiterz-investment-v0");
  const worse = await planningFixture({ managed: true, existing: true, nativeBalance: 3_000_000, worseSponsoredFallback: true }).run();
  assert.equal(worse.kind, "direct-user-funded");
  assert.equal(worse.investment.profile, "managed-swap-v0");
});

test("quote-only SOL valuation accepts all documented router contracts", async () => {
  for (const router of ["jupiterz", "metis", "dflow", "okx"]) {
    const plan = await planningFixture({ nativeBalance: 3_000_000, valuationOverride: router === "jupiterz" ?
      { router, slippageBps: 0, otherAmountThreshold: "23393" } : { router } }).run();
    assert.equal(plan.kind, "direct-user-funded");
    assert.equal(plan.terms.valuationSource, "sol-usdc-indicative-quote");
    assert.equal(plan.attempts.find(attempt => attempt.stage === "valuation")?.router, router);
  }
});

test("live plan HTTP requires the Owner and projects funding terms with no operation or packet", async () => {
  const planner = planningFixture();
  const body = { wallet: taker, assetId: "aaplx", inputAtoms: amountIn };
  const runtime = {
    config: { capabilities: { orders: true, balances: true } },
    reader: {
      async authorize(token: string, wallet: string) {
        if (token !== "owner-fixture" || wallet !== taker) throw new Error("private-identity");
        return { userId: "owner-fixture", sessionId: "private-session", expiresAt: expiry / 1000 };
      },
      planTicket: (_token: string, _wallet: string, _direction: "buy" | "sell", atoms: string) => planner.planTicket(atoms),
      async planInvestment(_token: string, _wallet: string, direction: "buy" | "sell", atoms: string) {
        assert.equal(direction, "buy");
        return { ...await planner.run(atoms), requestId: "private-request", transaction: "private-packet",
          canConfirm: true, operationId: "private-operation" };
      },
    },
    get storage() { return assert.fail("Planning HTTP must not open a journal operation"); },
    get investment() { return assert.fail("Planning HTTP must not access financial capabilities"); },
  };
  const send = async (token: string | undefined, extra: Record<string, unknown> = {}, origin = "https://preview.example", ticket = false) => {
    const raw = JSON.stringify({ ...body, ...extra });
    const response = await handleCanaryPlan(new Request("https://preview.example/api/trading/canary-plan", {
      method: "POST", headers: { origin, "sec-fetch-site": "same-origin",
        "content-type": "application/json", "content-length": String(raw.length) }, body: raw,
    }), token, () => Promise.resolve(runtime), () => now, ticket);
    assert.match(response.headers.get("cache-control") ?? "", /private.*no-store/u);
    return response;
  };
  assert.equal((await send(undefined)).status, 401);
  assert.equal((await send("non-owner")).status, 401);
  assert.equal((await send("owner-fixture", { wallet: key(99) })).status, 401);
  assert.equal((await send("owner-fixture", { inputAtoms: "18446744073709551616" })).status, 400);
  assert.equal((await send("owner-fixture", { assetId: "spyx" })).status, 400);
  assert.equal((await send("owner-fixture", {}, "https://elsewhere.example")).status, 400);
  assert.equal(planner.calls.length, 0);
  const result = await send("owner-fixture");
  assert.equal(result.status, 200);
  const plan = await result.json();
  assert.equal(plan.classification, "funding-required");
  assert.equal(plan.eligibleForExecution, false);
  assert.equal(plan.terms.verification, "conditional");
  assert.equal(plan.terms.fundingVerification, "simulated");
  assert.doesNotMatch(JSON.stringify(plan), /private-|operationId|canConfirm|messageCommitment|balanceEffectCommitment/u);
  const ticket = await send("owner-fixture", { direction: "buy" }, "https://preview.example", true);
  assert.equal(ticket.status, 200);
  const presentation = await ticket.json();
  assert.ok(presentation.terms.costs.preparation);
  assert.equal(presentation.terms.costs.total, "10");
  assert.doesNotMatch(JSON.stringify(presentation), /router|attempts|lamports|operationId|canConfirm|messageCommitment|transaction/iu);
});

test("protected plan HTTP keeps the managed cap, rate-limit metadata and successful fallback history", async () => {
  const attempts = [
    { router: "metis", stage: "investment", result: "rejected", route: [{ label: "Orca Whirlpool", bps: 10000 }],
      requestedSlippageBps: null, returnedSlippageBps: 100,
      diagnostic: { code: "policy_sale_output_quoted", metadata: { actual: 2_000_001, limit: 2_000_000, private: "provider text" } } },
    { router: "jupiterz", stage: "investment", result: "verified", route: [{ label: "JupiterZ RFQ", bps: 10000 }],
      requestedSlippageBps: 100, returnedSlippageBps: 0 },
    { router: "jupiterz", stage: "investment", result: "rejected", route: [],
      requestedSlippageBps: 100, returnedSlippageBps: null,
      diagnostic: { code: "jupiter_rate_limited", metadata: { httpStatus: 429 } } },
  ];
  const plan = { eligibleForExecution: false, totalUsdcBudgetAtoms: amountIn, direction: "buy", attempts,
    orderRequests: 3, optionalAlternative: null, kind: "unavailable", reason: "rate-limited", failure: "rate-limit",
    retryAt: now + 60_000 };
  const runtime = {
    config: { capabilities: { orders: true, balances: true } },
    reader: {
      async authorize() { return { userId: "plan-cap-owner", sessionId: "plan-session", expiresAt: Number.MAX_SAFE_INTEGER }; },
      async planInvestment() {
        return plan as unknown as Awaited<ReturnType<ReturnType<typeof createCanaryReader>["planInvestment"]>>;
      },
    },
  };
  const body = JSON.stringify({ wallet: taker, assetId: "aaplx", inputAtoms: amountIn });
  const response = await handleCanaryPlan(new Request("https://preview.example/api/trading/canary-plan", {
    method: "POST", headers: { origin: "https://preview.example", "sec-fetch-site": "same-origin",
      "content-type": "application/json", "content-length": String(body.length) }, body,
  }), "plan-token", async () => runtime, () => now);
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.reason, "rate-limited");
  assert.equal(payload.failure, "rate-limit");
  assert.equal(payload.orderRequests, 3);
  assert.equal(payload.attempts.length, 3);
  assert.deepEqual(payload.attempts[0].diagnostic,
    { code: "policy_sale_output_quoted", metadata: { actual: 2_000_001, limit: 2_000_000 } });
  assert.equal(payload.attempts[1].result, "verified");
  assert.equal(payload.attempts[1].diagnostic, undefined);
  assert.deepEqual(payload.attempts[2].diagnostic, { code: "jupiter_rate_limited", metadata: { httpStatus: 429 } });
});

test("protected plan HTTP success keeps actual fallback attempt history", async () => {
  const planner = planningFixture({ existing: true, nativeBalance: 3_000_000, transient: ["no-route"] });
  const runtime = {
    config: { capabilities: { orders: true, balances: true } },
    reader: {
      async authorize() { return { userId: "plan-success-owner", sessionId: "plan-success-session", expiresAt: Number.MAX_SAFE_INTEGER }; },
      planInvestment(_token: string, _wallet: string, _direction: "buy" | "sell", atoms: string) {
        return planner.run(atoms);
      },
    },
  };
  const body = JSON.stringify({ wallet: taker, assetId: "aaplx", inputAtoms: amountIn });
  const response = await handleCanaryPlan(new Request("https://preview.example/api/trading/canary-plan", {
    method: "POST", headers: { origin: "https://preview.example", "sec-fetch-site": "same-origin",
      "content-type": "application/json", "content-length": String(body.length) }, body,
  }), "plan-token", async () => runtime, () => now);
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.notEqual(payload.terms, null);
  assert.ok(payload.attempts.length >= 2, JSON.stringify(payload.attempts));
  assert.equal(payload.attempts[0].diagnostic.code, "jupiter_no_route");
  assert.equal(payload.attempts.at(-1).result, "verified");
  assert.equal(payload.attempts.at(-1).diagnostic, undefined);
});

test("ticket endpoint keeps successful presentation routing-free and exposes failed attempt history", async () => {
  const send = async (planner: ReturnType<typeof planningFixture>, userId: string) => {
    const runtime = {
      config: { capabilities: { orders: true, balances: true } },
      reader: {
        async authorize() { return { userId, sessionId: "ticket-session", expiresAt: Number.MAX_SAFE_INTEGER }; },
        planTicket(_token: string, _wallet: string, _direction: "buy" | "sell", atoms: string) {
          return planner.planTicket(atoms);
        },
        async planInvestment() { assert.fail("ticket requests cannot plan an investment"); },
      },
    };
    const body = JSON.stringify({ wallet: taker, assetId: "aaplx", inputAtoms: "2700000", direction: "sell" });
    return handleCanaryPlan(new Request("https://preview.example/api/trading/canary-plan", {
      method: "POST", headers: { origin: "https://preview.example", "sec-fetch-site": "same-origin",
        "content-type": "application/json", "content-length": String(body.length) }, body,
    }), "ticket-token", async () => runtime, () => now, true);
  };
  const success = await send(planningFixture({ executionPolicy: d4aInvestmentPolicy, sell: true, existing: true,
    managed: true, avoidSponsoredFallback: true, nativeBalance: 3_000_000, quotedOutput: "2000001",
    fallbackOutput: "1999000" }), "ticket-success-owner");
  assert.equal(success.status, 200);
  const presentation = await success.json();
  assert.ok(presentation.terms);
  // The Owner-facing ticket stays presentation-only on success.
  assert.equal(presentation.attempts, undefined);
  assert.doesNotMatch(JSON.stringify(presentation), /router|attempts/u);
  const failure = await send(planningFixture({ executionPolicy: d4aInvestmentPolicy, sell: true, existing: true,
    managed: true, avoidSponsoredFallback: true, nativeBalance: 3_000_000, quotedOutput: "2000001",
    requestCapacity: 1 }), "ticket-failure-owner");
  const refused = await failure.json();
  assert.equal(refused.diagnostic.code, "policy_sale_output_quoted");
  assert.ok(refused.attempts.some((attempt: { diagnostic?: { code: string } }) =>
    attempt.diagnostic?.code === "jupiter_rate_limited"), JSON.stringify(refused.attempts));
});

test("fails closed on insufficient funding, unsafe refund, unsupported routers, missing or inconsistent evidence and stale responses", async () => {
  for (const [settings, reason] of [
    [{ badFunding: true }, "insufficient-funding-output"],
    [{ reduceUnavailable: true }, "investment-requote-unavailable"],
    [{ rejectFundingCpi: true }, "funding-unavailable"],
    [{ inconsistentNative: true }, "no-supported-route"],
    [{ missingFee: true }, "no-supported-route"],
    [{ unknownInstruction: true }, "no-supported-route"],
    [{ stale: true }, "stale-evidence"],
    [{ def: "rate-limit" }, "rate-limited"],
    [{ sell: true }, "sell-requires-existing-funds"],
  ] as const) {
    const fixture = planningFixture(settings);
    const plan = await fixture.run();
    assert.equal(plan.kind, "unavailable", JSON.stringify({ settings, plan }));
    assert.equal(plan.reason, reason, JSON.stringify({ settings, plan }));
    assert.doesNotMatch(JSON.stringify(plan), /private raw provider failure/u);
    if ("def" in settings) assert.equal(fixture.calls.length, 1);
    if ("sell" in settings) assert.ok(fixture.calls.every(call => !call.funding));
  }
  for (const def of ["dflow", "okx"]) {
    const plan = await planningFixture({ def, sponsorship: "jupiter" }).run();
    assert.equal(plan.kind, "direct-sponsored", JSON.stringify(plan));
    assert.equal(plan.attempts[0].result, "rejected");
  }
});

test("suggestions require a usable primary, verified complete sponsorship and balance headroom", async () => {
  const fixture = planningFixture({ nativeBalance: 3_000_000, alternativeSponsorship: true, rejectFirst: true });
  const plan = await fixture.run("9850000", "9000000");
  assert.equal(plan.kind, "unavailable");
  assert.equal(plan.optionalAlternative, null);
  assert.equal(plan.totalUsdcBudgetAtoms, "9850000");
  assert.equal(fixture.calls.length, 1);
  for (const [settings, alternative] of [
    [{ nativeBalance: 3_000_000 }, "9000000"],
    [{ nativeBalance: 3_000_000, alternativeSponsorship: true }, "10000001"],
  ] as const) {
    assert.equal((await planningFixture(settings).run(undefined, alternative)).optionalAlternative, null);
  }
});

test("normal ticket recovers with exact input at 1, 5 and 10 USDC across repeated route scenarios", async t => {
  const rows = [];
  for (const atoms of ["1000000", "5000000", "10000000"]) {
    for (const transient of [[], ["no-route"], ["quote-only"], ["expired"]] as const) {
      const fixture = planningFixture({ existing: true, transient: [...transient] });
      const start = performance.now();
      const result = await fixture.planTicket(atoms);
      assert.ok(result.terms, JSON.stringify({ atoms, transient, result, calls: fixture.calls }));
      assert.equal(result.terms.inputAtoms, atoms);
      assert.equal(fixture.calls.length, transient.length + 1);
      rows.push({ atoms, failure: transient[0] ?? "none", calls: fixture.calls.length,
        elapsedMs: Number((performance.now() - start).toFixed(2)) });
    }
  }
  t.diagnostic(JSON.stringify(rows));
});

test("an incompatible Dflow packet automatically falls back to independently verified JupiterZ", async () => {
  const fixture = planningFixture({ managed: true, managedRouter: "dflow", sponsorship: "jupiter", nativeBalance: 3_000_000 });
  const plan = await fixture.run();
  assert.equal(plan.kind, "direct-sponsored");
  assert.equal(plan.investment.router, "jupiterz");
  assert.equal(plan.attempts[0]?.diagnostic?.reason, "managed-exact-input-unestablished");
  assert.deepEqual(fixture.calls.map(call => call.only), [undefined, { excludeRouter: "dflow" }]);
});

test("optional throttling preserves an independently valued primary and suppresses only the missing suggestion", async () => {
  const fixture = planningFixture({ nativeBalance: 3_000_000, alternativeSponsorship: true, throttleSuggestion: true });
  const result = await fixture.planTicket("4500000");
  assert.ok(result.terms);
  assert.notEqual(result.terms.costs.additional, null);
  assert.equal(result.terms.costs.alternative, null);
  assert.ok(fixture.calls.findIndex(call => !call.taker) < fixture.calls.findIndex(call => call.atoms === "9000000"));
});

test("normal ticket exhausts no-route recovery and stops on a permanent balance rejection", async () => {
  const routes = planningFixture({ existing: true, transient: ["no-route", "no-route", "no-route"] });
  const missing = await routes.planTicket("5000000");
  assert.equal(missing.reason, "no-supported-route");
  assert.equal(missing.failure, "no-provider-route");
  assert.ok(Array.isArray(missing.attempts) && missing.attempts.length > 0);
  assert.ok(missing.attempts.every(attempt => typeof attempt.stage === "string"));
  assert.equal(routes.calls.length, 2);
  const balance = planningFixture({ existing: true, transient: ["no-route", "balance"] });
  const result = await balance.planTicket("5000000");
  assert.equal(result.reason, "insufficient-balance");
  assert.equal(result.retryAfterMs, undefined);
  assert.equal(balance.calls.length, 2);
});

test("normal ticket suggestions probe one larger verified amount within the budget", async () => {
  const fixture = planningFixture({ nativeBalance: 3_000_000, alternativeSponsorship: true });
  const result = await fixture.planTicket("4500000");
  assert.ok(result.terms);
  assert.equal(result.terms.costs.sponsored, false);
  assert.equal(result.terms.costs.alternative?.amount, "9");
  assert.ok(fixture.calls.some(call => call.atoms === "9000000" && call.taker));
  const unsupported = await fixture.planTicket("4700000");
  assert.ok(unsupported.terms);
  assert.equal(unsupported.terms.costs.alternative, null);
});

test("automatic continuation rejects weaker minimums, higher costs and expired consent", async () => {
  const plan = await planningFixture({ managed: true, avoidSponsoredFallback: true }).run();
  assert.equal(plan.kind, "funding-required");
  if (plan.kind !== "funding-required") return;
  const { investment, funding, terms } = plan;
  const parent: ParentInvestmentAuthorization = {
    deadline: expiry, assetMint: investment.outputMint, quantityScale: terms.quantityScale,
    budgetAtoms: plan.totalUsdcBudgetAtoms, fundingDebitAtoms: funding.inputAtoms,
    maximumFundingAtoms: funding.inputAtoms, fundingMinimumCreditAtoms: funding.minimumOutputAtoms,
    remainingAtoms: investment.inputAtoms, minimumSharesAtoms: investment.minimumOutputAtoms,
    maximumNativeAtoms: investment.costs.netNativeConsumptionLamports,
    maximumUpfrontAtoms: investment.costs.upfrontLamports,
    maximumSetupAtoms: investment.costs.setup.lamports, setupPayer: investment.costs.setup.payer,
    maximumTradingRateBps: investment.costs.tradingFee.rateBps,
    maximumSlippageBps: 100, maximumPriceImpactBps: 150,
  };
  const child = { ...investment, assetMint: investment.outputMint, quantityScale: terms.quantityScale };
  assert.equal(withinInvestmentAuthorization(parent, child, now), true);
  assert.equal(withinInvestmentAuthorization(parent, child, expiry), false);
  assert.equal(withinInvestmentAuthorization(parent, { ...child, minimumOutputAtoms: "1" }, now), false);
  assert.equal(withinInvestmentAuthorization(parent, { ...child, inputAtoms: plan.totalUsdcBudgetAtoms }, now), false);
  assert.equal(withinInvestmentAuthorization(parent, { ...child, costs: { ...child.costs,
    netNativeConsumptionLamports: String(BigInt(parent.maximumNativeAtoms) + BigInt(1)) } }, now), false);
  assert.equal(withinInvestmentAuthorization(parent, { ...child, assetMint: key(88) }, now), false);
});

test("temporary taker account refunds reduce net cost while preserving the required upfront balance", () => {
  const noCost = { payer: null, lamports: "0" } as const;
  const temporary = { payer: "taker", lamports: "1500000" } as const;
  const costs = investmentCosts({ signature: noCost, priority: noCost, setup: noCost,
    temporaryFunding: temporary, temporaryRefund: temporary, reportedSetupLamports: "0",
    tradingFee: { payer: "taker", recipient: null, rateBps: 2, feeMint: input.mint, platformRateBps: null, platformAtoms: null, totalAtoms: null },
    nativeAvailable: "1500000", minimumResidual: "650240" });
  assert.equal(costs.upfrontLamports, "1500000");
  assert.equal(costs.netNativeConsumptionLamports, "0");
  assert.equal(costs.nativeRequiredLamports, "1500000");
  assert.equal(costs.residualLamports, "1500000");
});

test("Preview failure classes distinguish routing, format, simulation, funds, slippage, canary, rate limit and timeout", () => {
  for (const [code, expected] of [
    ["jupiter_no_route", "no-provider-route"], ["jupiter_malformed_response", "unsupported-format"],
    ["jupiter_missing_transaction", "unsupported-format"], ["jupiter_router_mismatch", "unsupported-format"],
    ["jupiter_wallet_requirement", "unsupported-format"], ["provider_expiry_missing", "unsupported-format"],
    ["mint_scale_changed", "unsupported-format"], ["balance_accounts", "simulation-failure"],
    ["simulation_profile", "simulation-failure"],
    ["policy_slippage", "slippage-restriction"], ["policy_sale_output_unverified", "canary-restriction"],
    ["jupiter_rate_limited", "rate-limit"], ["jupiter_timeout", "timeout"],
  ] as const) assert.equal(investmentFailureKind(code), expected, code);
  assert.equal(investmentFailureKind("simulation_rpc_error", undefined, {
    code: "simulation_rpc_error", metadata: { insufficientLamports: 1 } }), "insufficient-network-funds");
  assert.equal(investmentFailureKind("simulation_rpc_error"), "simulation-failure");
  assert.equal(investmentFailureKind(undefined, "funding-unavailable"), "insufficient-network-funds");
});

test("planning keeps all financial controls inactive", () => {
  for (const gate of ["approved", "approval", "reservation", "signing", "execution", "deposits", "withdrawals"] as const) {
    assert.equal(canaryPolicy[gate], false);
  }
  assert.equal(proposedInvestmentPolicy.approved, false);
  for (const capability of ["APPROVAL", "RESERVATIONS", "SIGNING", "EXECUTION", "DEPOSITS", "WITHDRAWALS"]) {
    for (const version of [canaryPolicy.version, proposedInvestmentPolicy.version]) assert.throws(() => readCanaryConfiguration({
      DEBRO_ENVIRONMENT: "gecko-mainnet", VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_REF: "gecko-mainnet",
      DEBRO_CANARY_NETWORK: "mainnet", DEBRO_CANARY_READ_ONLY: "true", NEXT_PUBLIC_DEBRO_CANARY: "true",
      DEBRO_CANARY_RPC_URL: "https://rpc.example.invalid", DEBRO_CANARY_DATABASE_URL: "postgresql://fixture:fixture@localhost/db?sslmode=require",
      DEBRO_CANARY_PRIVY_APP_ID: "fixture", NEXT_PUBLIC_PRIVY_APP_ID: "fixture", NEXT_PUBLIC_PRIVY_CLIENT_ID: "fixture",
      DEBRO_CANARY_POLICY_VERSION: version, ["DEBRO_CANARY_ENABLE_" + capability]: "true",
    }), /canary-financial-capability-unapproved/u);
  }
});

test("D4-A plans only the exact direct buy and accepts supported v0 buy profiles", async () => {
  const executionPolicy = d4aInvestmentPolicy;
  for (const [managed, profile] of [[false, "jupiterz-investment-v0"], [true, "managed-swap-v0"]] as const) {
    const fixture = planningFixture({ executionPolicy, existing: true, managed, nativeBalance: 3_000_000, avoidSponsoredFallback: true });
    const reader = fixture.makeReader(async () => "0");
    for (const amount of ["999999", "1000001"]) {
      assert.equal((await fixture.planTicket(amount)).reason, "invalid-budget");
      await assert.rejects(reader.prepareExecutionOrder("fixture", taker, "buy", amount, executionPolicy));
    }
    assert.equal(fixture.calls.length, 0);
    const review = await reader.prepareExecutionOrder("fixture", taker, "buy", "1000000", executionPolicy);
    assert.equal(review.profile, profile);
    assert.equal(review.inputAtoms, "1000000");
    assert.equal(review.execution.leg.kind, "direct");
    assert.equal(fixture.calls[0].only, undefined);
  }
  const unfunded = planningFixture({ executionPolicy, managed: true, avoidSponsoredFallback: true });
  await assert.rejects(unfunded.makeReader(async () => "0").prepareExecutionOrder("fixture", taker, "buy", "1000000", executionPolicy));
  assert.ok(unfunded.calls.every(call => !call.funding));
});

test("D4-A sale starts with unrestricted routing and requires output fixed at no more than 2 USDC", async () => {
  const executionPolicy = d4aInvestmentPolicy;
  const options = { executionPolicy, sell: true, existing: true };
  const fallback = planningFixture({ ...options, managed: true, quotedOutput: "2000000" });
  const sale = await fallback.makeReader(async () => "0").prepareExecutionOrder("fixture", taker, "sell", "2700000", executionPolicy);
  assert.equal(sale.profile, "jupiterz-investment-v0");
  assert.equal(sale.outputAtoms, "2000000");
  assert.deepEqual(fallback.calls.map(call => call.only), [undefined, { excludeRouter: "metis" }]);
  const managedOnly = planningFixture({ ...options, managed: true, avoidSponsoredFallback: true, quotedOutput: "1900000" });
  await assert.rejects(managedOnly.makeReader(async () => "0").prepareExecutionOrder("fixture", taker, "sell", "2700000", executionPolicy));
  const over = planningFixture({ ...options, quotedOutput: "2000001" });
  await assert.rejects(over.makeReader(async () => "0").prepareExecutionOrder("fixture", taker, "sell", "2700000", executionPolicy), /policy_sell_volume/u);
});

test("an over-cap managed sale keeps its primary cap diagnostic while bounded fallback is attempted", async () => {
  const fixture = planningFixture({ executionPolicy: d4aInvestmentPolicy, sell: true, existing: true, managed: true,
    avoidSponsoredFallback: true, nativeBalance: 3_000_000, quotedOutput: "2000000", simulatedCredit: 1001 });
  const error = await fixture.makeReader(async () => "0")
    .prepareExecutionOrder("fixture", taker, "sell", "2700000", d4aInvestmentPolicy).catch(value => value);
  assert.ok(error instanceof CanaryReviewFailure, String(error));
  assert.equal(error.diagnostic.code, "policy_sale_output_quoted");
  // The rejected managed route must not remove the bounded fixed-output RFQ attempt.
  assert.ok(error.attempts!.length >= 2, JSON.stringify(error.attempts));
  assert.ok(error.attempts!.some(attempt => attempt.router === "jupiterz") ||
    fixture.calls.length >= 2, JSON.stringify(fixture.calls.map(call => call.only)));
});

test("a rate-limited bounded fallback keeps the managed cap primary with its own retry metadata", async () => {
  const fixture = planningFixture({ executionPolicy: d4aInvestmentPolicy, sell: true, existing: true, managed: true,
    avoidSponsoredFallback: true, nativeBalance: 3_000_000, quotedOutput: "2000001", requestCapacity: 1 });
  const error = await fixture.makeReader(async () => "0")
    .prepareExecutionOrder("fixture", taker, "sell", "2700000", d4aInvestmentPolicy).catch(value => value);
  assert.ok(error instanceof CanaryReviewFailure, String(error));
  // The managed cap is the actionable cause even though the fallback was rate
  // limited; the rate-limit outcome stays independently visible in history.
  assert.equal(error.diagnostic.code, "policy_sale_output_quoted");
  assert.deepEqual(error.diagnostic.metadata, { actual: 2_000_001, limit: 2_000_000 });
  assert.equal(error.retryAt, fixture.now() + 60_000);
  assert.ok(error.attempts?.some(attempt => attempt.diagnostic?.code === "policy_sale_output_quoted"),
    JSON.stringify(error.attempts));
  assert.ok(error.attempts?.some(attempt => attempt.diagnostic?.code === "jupiter_rate_limited"),
    JSON.stringify(error.attempts));
  // Attempt presentation is retained: router, route summary and slippage values
  // survive alongside the primary cap and the independent rate-limit row.
  const capAttempt = error.attempts?.find(attempt => attempt.diagnostic?.code === "policy_sale_output_quoted");
  assert.equal(capAttempt?.router, "metis");
  assert.deepEqual(capAttempt?.route, [{ label: "Orca Whirlpool", bps: 10000 }]);
  assert.equal(capAttempt?.returnedSlippageBps, 100);
});

test("a successful bounded fallback keeps its sanitized attempt history", async () => {
  const fixture = planningFixture({ executionPolicy: d4aInvestmentPolicy, sell: true, existing: true, managed: true,
    avoidSponsoredFallback: true, nativeBalance: 3_000_000, quotedOutput: "2000001", fallbackOutput: "1999000" });
  const order = await fixture.makeReader(async () => "0")
    .prepareExecutionOrder("fixture", taker, "sell", "2700000", d4aInvestmentPolicy);
  assert.equal(order.profile, "jupiterz-investment-v0");
  const attempts = (order as { attempts?: readonly { router: string | null; result: string; diagnostic?: { code: string } }[] }).attempts;
  assert.ok(attempts, "a successful executable review must return its attempt history");
  assert.deepEqual(attempts.map(attempt => attempt.diagnostic?.code), ["policy_sale_output_quoted", undefined]);
  assert.equal(attempts.at(-1)?.router, "jupiterz");
  assert.equal(attempts.at(-1)?.result, "verified");
});

test("a fresh successful executable review returns attempts while a replay does not reroute", async () => {
  const fixture = planningFixture({ executionPolicy: d4aInvestmentPolicy, sell: true, existing: true, managed: true,
    avoidSponsoredFallback: true, nativeBalance: 3_000_000, quotedOutput: "2000001", fallbackOutput: "1999000" });
  const reader = fixture.makeReader(async () => "0");
  const order = await reader.prepareExecutionOrder("fixture", taker, "sell", "2700000", d4aInvestmentPolicy);
  const expiresAt = Date.now() + 30_000;
  const review = { operationId: "fresh-fallback-review", commitment: "fresh-fallback-commitment",
    slippage: { mode: "auto" as const }, authorizationRevision: undefined, terms: {
      direction: "sell" as const, assetId: "aaplx", inputAtoms: "2700000", outputAtoms: order.outputAtoms,
      minimumOutputAtoms: order.minimumOutputAtoms, expiresAt, eligibleForExecution: false as const,
      display: { input: "2.7", output: "1.999", minimum: "1.999", orderPrice: "1", tradingRate: "0",
        additionalFees: "0", totalSettlement: "2.7", expiresAt },
    } };
  let stored: typeof review | null = null;
  let prepares = 0;
  const runtime = {
    config: { wallet: taker, capabilities: { orders: true } },
    reader: {
      async authorize() { return { userId: "fixture-owner", sessionId: "fixture", expiresAt: expiresAt / 1000 }; },
      async prepareOrder() {
        prepares++;
        return order as unknown as Awaited<ReturnType<typeof reader.prepareOrder>>;
      },
    },
    storage: {
      async getReviewByRequest() { return stored; },
      async saveReview() { stored = review; return review; },
    },
    investment: { canConfirm: () => false },
  };
  const body = JSON.stringify({ wallet: taker, assetId: "aaplx", direction: "sell", inputAtoms: "2700000", key: "fresh-fallback" });
  const send = () => handleCanaryReview(new Request("http://localhost/api/trading/canary-review", {
    method: "POST", headers: { "sec-fetch-site": "same-origin", "content-type": "application/json", "content-length": String(body.length) }, body,
  }), "fixture-token", async () => runtime);
  const fresh = await send();
  assert.equal(fresh.status, 200);
  const payload = await fresh.json();
  assert.deepEqual(payload.attempts.map((attempt: { diagnostic?: { code: string } }) => attempt.diagnostic?.code),
    ["policy_sale_output_quoted", undefined]);
  assert.equal(payload.attempts.at(-1).result, "verified");
  assert.equal(prepares, 1);
  // A replay returns the durable review without rerouting to rebuild history.
  const replay = await send();
  assert.equal(replay.status, 200);
  assert.equal((await replay.json()).attempts, undefined);
  assert.equal(prepares, 1);
});

test("an over-cap managed quote also continues into the bounded alternate search", async () => {
  const fixture = planningFixture({ executionPolicy: d4aInvestmentPolicy, sell: true, existing: true, managed: true,
    avoidSponsoredFallback: true, nativeBalance: 3_000_000, quotedOutput: "2000001" });
  const result = await fixture.makeReader(async () => "0")
    .prepareExecutionOrder("fixture", taker, "sell", "2700000", d4aInvestmentPolicy).catch(value => value);
  // The early quoted-output cap must not terminate discovery on the first route.
  assert.ok(fixture.calls.length >= 2, JSON.stringify(fixture.calls.map(call => call.only)));
  if (result instanceof CanaryReviewFailure) {
    assert.equal(result.diagnostic.code, "policy_sale_output_quoted");
    assert.ok(result.attempts?.some(attempt => attempt.diagnostic?.code === "policy_sale_output_quoted"),
      JSON.stringify(result.attempts));
  } else {
    assert.ok(BigInt(result.outputAtoms) <= BigInt(2000000), result.outputAtoms);
  }
});

test("unsafe u64 diagnostics keep exact decimal strings", async () => {
  const fixture = planningFixture({ executionPolicy: d4aInvestmentPolicy });
  const error = await fixture.makeReader(async () => "0")
    .prepareExecutionOrder("fixture", taker, "buy", "9007199254740993", d4aInvestmentPolicy).catch(value => value);
  assert.ok(error instanceof CanaryReviewFailure);
  assert.equal(error.diagnostic.code, "policy_buy_amount");
  assert.equal(error.diagnostic.metadata!.actual, "9007199254740993");
  assert.equal(error.diagnostic.metadata!.limit, 1000000);
});

test("custom slippage is passed exactly and never silently widened", async () => {
  const fixture = planningFixture({ managed: true, existing: true, nativeBalance: 3_000_000 });
  const reader = fixture.makeReader(async () => "0");
  const review = await reader.planTicket("fixture-token", taker, "buy", "1000000", undefined, { mode: "custom", bps: 250 });
  assert.ok(review.terms);
  assert.equal(review.terms.requestedSlippageBps, 250);
  assert.ok(review.terms.returnedSlippageBps <= 250);
  assert.deepEqual(fixture.calls[0].only, { slippageBps: 250 });
  assert.ok(fixture.calls.every(call => call.only === undefined || typeof call.only !== "object" || call.only.slippageBps === 250));

  // A provider return above an explicit custom value is rejected, never
  // requoted with a wider tolerance.
  assert.throws(() => validatePlanningQuote({
    router: "metis", inputMint: input.mint, outputMint: output.mint, inAmount: "1000000", outAmount: "2000000",
    otherAmountThreshold: "1980000", swapMode: "ExactIn", taker: null, transaction: null,
    priceImpact: 0, slippageBps: 100,
  }, { inputMint: input.mint, outputMint: output.mint, inputAtoms: "1000000" }, null,
  { maximumSlippageBps: 50, maximumPriceImpactBps: 150 }, 50), /policy_slippage/u);
});

test("custom slippage stays the selected mode on a JupiterZ-only fallback request", async () => {
  const fixture = planningFixture({ existing: true, nativeBalance: 3_000_000, def: "jupiterz", managed: false,
    avoidSponsoredFallback: true });
  const reader = fixture.makeReader(async () => "0");
  const policy = { ...proposedInvestmentPolicy, approved: true };
  const order = await reader.prepareExecutionOrder("fixture", taker, "buy", "10000000", policy, undefined, undefined,
    { mode: "custom", bps: 250 });
  assert.ok(fixture.calls.length > 0);
  assert.ok(fixture.calls.every(call => typeof call.only === "object" && call.only?.slippageBps === 250),
    JSON.stringify(fixture.calls.map(call => call.only)));
  assert.equal(order.execution.presentation.requestedSlippageBps, 250);
  assert.equal(order.execution.presentation.returnedSlippageBps, 0);
});

test("general managed ExactIn sales are supported when the canary fixed-output policy is not applied", async () => {
  const policy = { ...proposedInvestmentPolicy, approved: true, saleRequiresCampaignPurchase: false,
    requireFixedSaleOutput: false, maximumSellOutputAtoms: "2000000" };
  const fixture = planningFixture({ sell: true, managed: true, existing: true, nativeBalance: 3_000_000,
    executionPolicy: policy, quotedOutput: "1900000" });
  const plan = await fixture.makeReader(async () => "0")
    .planInvestment("fixture-token", taker, "sell", "2700000");
  // The managed ExactIn sale is inspected and simulated rather than rejected
  // before inspection as a non-JupiterZ simulation profile.
  assert.ok(plan.attempts.some(attempt => attempt.router === "metis" && attempt.result === "verified"), JSON.stringify(plan.attempts));
  assert.ok(fixture.simulations.includes("investment"));
  assert.ok(plan.attempts.every(attempt => attempt.diagnostic?.code !== "simulation_profile"));
});

test("a managed sale discovers its fee destination from the simulation", async () => {
  const policy = { ...proposedInvestmentPolicy, approved: true, saleRequiresCampaignPurchase: false,
    requireFixedSaleOutput: false, maximumSellOutputAtoms: "2000000" };
  const fixture = planningFixture({ sell: true, managed: true, existing: true, nativeBalance: 3_000_000,
    executionPolicy: policy, quotedOutput: "1900000", platformFeeBps: 10, sharedRoute: true });
  const plan = await fixture.makeReader(async () => "0")
    .planInvestment("fixture-token", taker, "sell", "2700000");
  assert.ok(plan.attempts.some(attempt => attempt.router === "metis" && attempt.result === "verified"),
    JSON.stringify(plan.attempts));
});

test("a D4-A managed sale binds its instruction floor and the amended quoted-output cap", async () => {
  const read = (options: Parameters<typeof planningFixture>[0]) => planningFixture(options)
    .makeReader(async () => "0").prepareExecutionOrder("fixture", taker, "sell", "2700000", d4aInvestmentPolicy);
  const order = await read({ executionPolicy: d4aInvestmentPolicy, sell: true, existing: true,
    managed: true, avoidSponsoredFallback: true, nativeBalance: 3_000_000, quotedOutput: "1900000" });
  assert.equal(order.profile, "managed-swap-v0");
  assert.equal(order.execution?.managedSaleAuthorization, d4aManagedSaleAuthorization.version);
  assert.equal(order.execution?.authorization, d4aAuthorization.version);
  // The approval minimum is the instruction's ExactIn floor, not merely the
  // provider's possibly looser threshold.
  assert.equal(order.minimumOutputAtoms, "1881000");
  // The exact boundary is admitted while one atom of quoted output above it is not.
  assert.equal((await read({ executionPolicy: d4aInvestmentPolicy, sell: true, existing: true, managed: true,
    avoidSponsoredFallback: true, nativeBalance: 3_000_000, quotedOutput: "2000000" })).outputAtoms, "2000000");
  const overQuoted = await read({ executionPolicy: d4aInvestmentPolicy, sell: true, existing: true, managed: true,
    avoidSponsoredFallback: true, nativeBalance: 3_000_000, quotedOutput: "2000001" }).catch(error => error);
  assert.ok(overQuoted instanceof CanaryReviewFailure);
  assert.ok(["policy_sell_volume", "policy_sale_output_quoted"].includes(overQuoted.message));
  assert.deepEqual(overQuoted.diagnostic.metadata, { actual: 2_000_001, limit: 2_000_000 });
  // Independently simulated output is capped separately from the quote.
  const overSimulated = await read({ executionPolicy: d4aInvestmentPolicy, sell: true, existing: true, managed: true,
    avoidSponsoredFallback: true, nativeBalance: 3_000_000, quotedOutput: "2000000", simulatedCredit: 2000 }).catch(error => error);
  assert.ok(overSimulated instanceof CanaryReviewFailure);
  assert.equal(overSimulated.message, "policy_sale_output_quoted");
  assert.deepEqual(overSimulated.diagnostic.metadata, { actual: 2_001_000, limit: 2_000_000 });
});

test("D4-A executable orders recover from route-specific HTTP 400s within the exact purchase policy", async () => {
  for (const failure of ["no-route", "rfq-build"] as const) {
    const fixture = planningFixture({ existing: true, managed: true, nativeBalance: 3_000_000,
      avoidSponsoredFallback: true, transient: [failure], executionPolicy: d4aInvestmentPolicy });
    const order = await fixture.makeReader(async () => "0").prepareExecutionOrder("fixture", taker, "buy", "1000000", d4aInvestmentPolicy);
    assert.equal(order.inputAtoms, "1000000");
    assert.equal(order.policy, d4aInvestmentPolicy.version);
    assert.equal(order.execution.leg.kind, "direct");
    const orders = fixture.calls.filter(call => call.taker);
    assert.deepEqual(orders.slice(0, 2), [undefined, failure === "rfq-build" ? { excludeRouter: "jupiterz" } : undefined]
      .map(only => ({ atoms: "1000000", only, taker: true, funding: false })));
    assert.ok(orders.length <= 3 && orders.every(order => order.atoms === "1000000" && !order.funding));
  }

  // The earlier route-specific no-route stays primary over the later generic
  // HTTP rejection; a permanent balance response still supersedes it.
  for (const [failure, code] of [["invalid-request", "jupiter_no_route"], ["balance", "insufficient_balance"]] as const) {
    const fixture = planningFixture({ existing: true, transient: ["no-route", failure], executionPolicy: d4aInvestmentPolicy });
    await assert.rejects(fixture.makeReader(async () => "0").prepareExecutionOrder("fixture", taker, "buy", "1000000", d4aInvestmentPolicy),
      { message: code, retryAt: undefined });
    assert.equal(fixture.calls.length, 2);
  }
  const limited = planningFixture({ existing: true, transient: ["no-route"], requestCapacity: 1, executionPolicy: d4aInvestmentPolicy });
  await assert.rejects(limited.makeReader(async () => "0").prepareExecutionOrder("fixture", taker, "buy", "1000000", d4aInvestmentPolicy),
    { message: "jupiter_rate_limited", retryAt: limited.now() + 60_000 });
  assert.equal(limited.calls.length, 2);
});

test("managed Jupiter acceptance uses the original request and admits a report above the protected floor", async () => {
  const transaction = rfqPacket();
  let calls = 0;
  const exchange = createManagedJupiterExecute("offline-key", async (url, init) => {
    calls++;
    assert.equal(url, "https://api.jup.ag/swap/v2/execute");
    assert.equal(init?.method, "POST");
    assert.deepEqual(JSON.parse(String(init?.body)), { signedTransaction: transaction, requestId: "offline-order", lastValidBlockHeight: "404" });
    return Response.json({ status: "Success", code: 0, signature: getBase58Decoder().decode(new Uint8Array(64).fill(4)),
      slot: "303", totalInputAmount: "100", totalOutputAmount: "98" });
  });
  const order = { signedTransaction: transaction, requestId: "offline-order", lastValidBlockHeight: "404",
    inputAtoms: "100", outputAtoms: "99" };
  const managed = await exchange({ ...order, minimumOutputAtoms: "97" });
  assert.equal(managed.kind, "reported-success");
  assert.equal(managed.outputAtoms, "98");
  assert.equal((await exchange(order)).kind, "ambiguous");
  assert.equal((await exchange({ ...order, minimumOutputAtoms: "99" })).kind, "ambiguous");
  assert.equal(calls, 3);
});

test("general execution on disposable PostgreSQL", { skip: !process.env.DEBRO_TEST_POSTGRES_SOCKET }, async t => {
  const host = process.env.DEBRO_TEST_POSTGRES_SOCKET!;
  assert.match(host, /^\/tmp\/debro-tx-pg\.[a-zA-Z0-9]{8}$/u);
  const connect = () => postgres({ host, port: 5432, database: "debro_execution_fixture", user: "debro_fixture",
    password: "", ssl: false, max: 8, onnotice() {} });
  const sql = connect();
  t.after(() => sql.end());
  const migration = await sql.reserve();
  try {
    const apply = async (name: string) => migration.unsafe(await readFile(new URL(`../db/migrations/${name}.sql`, import.meta.url), "utf8"));
    for (const name of ["0001_transaction_journal", "0002_offline_investment_lifecycle", "0003_mainnet_readiness",
      "0004_canary_investment_lifecycle", "0008_canary_consent_provenance"]) await apply(name);
    await sql`INSERT INTO debro_transactions.canary_environment VALUES ('gecko-mainnet', ${walletNetworks.mainnet.genesis}, 'fixture')`;
    await assert.rejects(assertCanarySchema(sql, true), /canary-journal-migration-required/u);
    await t.test("the normal read-only planner works on the existing Preview schema", async () => {
      const fixture = planningFixture({ nativeBalance: 3_000_000 });
      const storage = await openCanaryStorage(sql, "fixture", fixture.now);
      const reader = fixture.makeReader(storage.heldAtoms);
      const plan = await reader.planTicket("fixture-token", taker, "buy", "5000000");
      assert.equal(plan.terms?.costs.total, "5");
      assert.equal((await sql`SELECT count(*)::int AS count FROM debro_transactions.intents`)[0].count, 0);
      assert.equal((await sql`SELECT count(*)::int AS count FROM debro_transactions.canary_reviews`)[0].count, 0);
    });
    await apply("0005_general_canary_execution");
    await apply("0006_replace_unsubmitted_continuations");
    await assert.rejects(assertCanarySchema(sql, true), /canary-quota-migration-or-grants-required/u);
    await apply("0007_jupiter_main_quota");
  } finally {
    migration.release();
  }

  await t.test("D4-A checks quota and append-only consent grants with a least-privilege runtime role", async () => {
    await sql.begin(async tx => {
      await tx`CREATE ROLE d4a_fixture_runtime`;
      await tx`GRANT USAGE ON SCHEMA debro_transactions TO d4a_fixture_runtime`;
      await tx`GRANT SELECT, INSERT ON debro_transactions.jupiter_main_quota TO d4a_fixture_runtime`;
      await tx`GRANT SELECT, INSERT ON debro_transactions.canary_approval_seals TO d4a_fixture_runtime`;
      await tx`GRANT SELECT, INSERT ON debro_transactions.canary_finalized_receipts TO d4a_fixture_runtime`;
      await tx`GRANT SELECT ON debro_transactions.canary_legacy_provenance TO d4a_fixture_runtime`;
      await tx`GRANT SELECT, INSERT ON debro_transactions.canary_reviews TO d4a_fixture_runtime`;
      await tx`SET LOCAL ROLE d4a_fixture_runtime`;
      await assert.rejects(assertCanarySchema(tx, true), /canary-quota-migration-or-grants-required/u);
      await tx`RESET ROLE`;
      await tx`GRANT UPDATE ON debro_transactions.jupiter_main_quota TO d4a_fixture_runtime`;
      await tx`SET LOCAL ROLE d4a_fixture_runtime`;
      await assertCanarySchema(tx, true);
      await tx`RESET ROLE`;
      // Append-only evidence stays unwritable even with every other grant.
      await tx`GRANT UPDATE ON debro_transactions.canary_approval_seals TO d4a_fixture_runtime`;
      await tx`SET LOCAL ROLE d4a_fixture_runtime`;
      await assert.rejects(assertCanarySchema(tx, true), /canary-consent-grants-required/u);
      await tx`RESET ROLE`;
      await tx`REVOKE UPDATE ON debro_transactions.canary_approval_seals FROM d4a_fixture_runtime`;
      // Legacy provenance is read-only to the runtime.
      await tx`GRANT INSERT ON debro_transactions.canary_legacy_provenance TO d4a_fixture_runtime`;
      await tx`SET LOCAL ROLE d4a_fixture_runtime`;
      await assert.rejects(assertCanarySchema(tx, true), /canary-consent-grants-required/u);
      await tx`RESET ROLE`;
      await tx`REVOKE INSERT ON debro_transactions.canary_legacy_provenance FROM d4a_fixture_runtime`;
      // A column-only UPDATE grant is still forbidden even when the table ACL
      // has no UPDATE, and the runtime cannot own the provenance.
      await tx`GRANT UPDATE (imported_by) ON debro_transactions.canary_legacy_provenance TO d4a_fixture_runtime`;
      await tx`SET LOCAL ROLE d4a_fixture_runtime`;
      await assert.rejects(assertCanarySchema(tx, true), /canary-consent-grants-required/u);
      await tx`RESET ROLE`;
      await tx`REVOKE UPDATE (imported_by) ON debro_transactions.canary_legacy_provenance FROM d4a_fixture_runtime`;
      // TRUNCATE is denied by readiness and by the database trigger itself.
      await tx`GRANT TRUNCATE ON debro_transactions.canary_approval_seals TO d4a_fixture_runtime`;
      await tx`SET LOCAL ROLE d4a_fixture_runtime`;
      await assert.rejects(assertCanarySchema(tx, true), /canary-consent-grants-required/u);
      await tx`RESET ROLE`;
      await tx`REVOKE TRUNCATE ON debro_transactions.canary_approval_seals FROM d4a_fixture_runtime`;
      await tx`ALTER TABLE debro_transactions.canary_approval_seals OWNER TO d4a_fixture_runtime`;
      await tx`SET LOCAL ROLE d4a_fixture_runtime`;
      await assert.rejects(assertCanarySchema(tx, true), /canary-consent-grants-required/u);
      await tx`RESET ROLE`;
      await tx`ALTER TABLE debro_transactions.canary_approval_seals OWNER TO CURRENT_USER`;
    });
    // The migration owner itself is not a valid runtime, even with every grant.
    await assert.rejects(assertCanarySchema(sql, true), /canary-consent-grants-required/u);
  });

  await t.test("independent PostgreSQL connections share Jupiter reservations and provider backoff", async () => {
    const other = connect();
    try {
      const scope = "gecko-mainnet:main";
      const first = createJupiterCoordinator(postgresJupiterQuota(sql, scope), 1);
      const second = createJupiterCoordinator(postgresJupiterQuota(other, scope), 1);
      const signal = new AbortController().signal;
      const reservations = await Promise.all([
        first.acquire("first", false, signal), second.acquire("second", false, signal),
      ]);
      assert.equal(reservations.filter(item => item === null).length, 1);
      const winner = reservations[0] === null ? "first" : "second";
      await first.release(winner, 429, new Headers({ "retry-after": "61" }));
      const retry = await second.acquire("third", false, signal);
      assert.ok(retry && retry.retryAt > Date.now() + 60_000);
      const isolated = createJupiterCoordinator(postgresJupiterQuota(other, "fixture-other-environment:main"), 1);
      assert.equal(await isolated.acquire("independent", false, signal), null);
    } finally {
      await other.end();
    }
  });

  async function setup(options: Parameters<typeof planningFixture>[0], amount = "10000000",
    slippage: { mode: "auto" } | { mode: "custom"; bps: number } = { mode: "auto" }) {
    await sql`TRUNCATE debro_transactions.canary_finalized_receipts, debro_transactions.canary_approval_seals,
      debro_transactions.canary_legacy_provenance, debro_transactions.canary_recovery, debro_transactions.intents,
      debro_transactions.canary_reviews`;
    const fixture = planningFixture(options);
    const storage = await openCanaryStorage(sql, "fixture", fixture.now);
    const reader = fixture.makeReader(storage.heldAtoms);
    const owner = { userId: fixture.config.ownerId, sessionId: "fixture", wallet: taker };
    const walletToken = "synthetic-session";
    let dispatches = 0;
    let submitted: string | undefined;
    const build = (journal = storage, source = fixture) => createCanaryInvestment(source.config,
      source === fixture ? reader : source.makeReader(journal.heldAtoms), journal, source.rpc, async order => {
      dispatches++;
      assert.equal(order.signedTransaction, submitted);
      assert.equal((await sql`SELECT status FROM debro_transactions.intents WHERE provider_request_id = ${order.requestId}`)[0].status,
        "pending");
      return { kind: "ambiguous", reason: "timeout" };
    }, source.now);
    const service = build();
    const order = await service.prepareReview(walletToken, taker, options?.sell ? "sell" : "buy", amount, undefined, slippage);
    assert.ok("execution" in order);
    const review = await storage.saveReview(order, "first-exact-review", slippage);
    assert.ok(review.messageCommitment);
    async function signReview(next: typeof review, derived = false, investment = service) {
      const { operationId, commitment } = next;
      if (!derived) {
        await assert.rejects(investment.startSigning(walletToken, taker, operationId), /signing-unavailable/u);
        await assert.rejects(investment.approve(walletToken, taker, operationId, "0".repeat(64)), /changed-canary-review/u);
        const approved = await Promise.all([investment.approve(walletToken, taker, operationId, commitment),
          investment.approve(walletToken, taker, operationId, commitment)]);
        assert.deepEqual(approved.map(row => row.status), ["prepared", "prepared"]);
      }
      const packet = await investment.startSigning(walletToken, taker, operationId);
      assert.equal(packet.messageCommitment, next.messageCommitment);
      const chain = "solana:mainnet" as const;
      const feature = "solana:signTransaction" as const;
      const signer = (transaction: Uint8Array) => {
        const parsed = decodeV0Transaction(Buffer.from(transaction).toString("base64"));
        const bytes = Buffer.from(transaction);
        sign(null, parsed.messageBytes, fixtureKey(2)).copy(bytes, 1 + 64 * parsed.signers.indexOf(taker));
        return { signedTransaction: bytes };
      };
      const signOnly = (messageCommitment: string) => signApprovedPrivyTransaction({
        wallet: { address: taker, standardWallet: { version: "1.0.0", name: "Synthetic wallet", icon: "data:image/svg+xml;base64,AA==",
          chains: [chain], accounts: [{ address: taker, publicKey: getAddressEncoder().encode(taker) as Uint8Array, chains: [chain], features: [feature] }],
          features: { [feature]: { version: "1.0.0", supportedTransactionVersions: [0], signTransaction: async () => [] } } },
        async signTransaction({ transaction }) { return signer(Uint8Array.from(transaction)); } },
        authenticatedUserId: owner.userId, verifiedAssociatedAddresses: [taker], selectedAddress: taker, chain,
        encodedTransaction: packet.transaction, expected: { ...packet.expected, lookupTables: new Map(packet.lookupTables) },
        approval: { userId: owner.userId, wallet: taker, chain, messageCommitment },
      });
      await assert.rejects(signOnly("0".repeat(64)), /unapproved-transaction-message/u);
      const signed = Buffer.from(await signOnly(packet.messageCommitment));
      const changed = Buffer.from(signed);
      changed[changed.length - 1] ^= 1;
      await assert.rejects(investment.submit(walletToken, taker, operationId, changed.toString("base64")));
      submitted = signed.toString("base64");
      const submit = () => investment.submit(walletToken, taker, operationId, submitted!);
      const results = await Promise.allSettled([submit(), submit()]);
      assert.equal(results.filter(row => row.status === "fulfilled").length, 1, JSON.stringify(results));
      assert.equal((await storage.operation(owner, operationId)).status, "pending");
      return { packet: packet.transaction, signed: submitted };
    }
    return { fixture, order, review, owner, storage, service, signReview, build, walletToken, dispatches: () => dispatches };
  }

  await t.test("the managed cap diagnostic survives later fallback policy and transport failures", () => {
    const cap = { code: "policy_sale_output_quoted" as const, metadata: { actual: "2000001", limit: "2000000" } };
    const later = { code: "policy_sell_volume" as const, metadata: { actual: "2000002", limit: "2000000" } };
    const chosen = primaryCanaryDiagnostic([{ diagnostic: cap }, { diagnostic: later }]);
    assert.equal(chosen?.code, "policy_sale_output_quoted");
    assert.deepEqual(chosen?.metadata, cap.metadata);
    assert.equal(primaryCanaryDiagnostic([{ diagnostic: { code: "jupiter_rate_limited" } }, { diagnostic: cap }])?.code,
      "policy_sale_output_quoted");
    assert.equal(primaryCanaryDiagnostic([{ diagnostic: { code: "jupiter_timeout" } }, { diagnostic: later }])?.code,
      "policy_sell_volume");
  });

  await t.test("a genuine pre-D4-R.3 writer row is authenticated only by Owner legacy provenance", async t => {
    const host = process.env.DEBRO_TEST_POSTGRES_SOCKET!;
    // The checked-in writer is byte-identical to 9a0e3bde. CI verifies the
    // digest instead of fetching remote Git history.
    const fixtureUrl = new URL("./fixtures/legacy-writer/", import.meta.url);
    const manifest = JSON.parse(readFileSync(new URL("manifest.json", fixtureUrl), "utf8"));
    const source = readFileSync(new URL("canary-storage.mts", fixtureUrl));
    assert.equal(createHash("sha256").update(source).digest("hex"), manifest.sha256);
    // Mirror the writer's original module graph with shims that re-export the
    // current dependency surface. The writer file itself is copied untouched.
    const runtime = mkdtempSync(join(process.cwd(), "tests", ".legacy-runtime-"));
    const writerDir = join(runtime, "lib", "transactions");
    const portfolioDir = join(runtime, "lib", "portfolio");
    mkdirSync(writerDir, { recursive: true });
    mkdirSync(portfolioDir, { recursive: true });
    writeFileSync(join(writerDir, "canary-storage.mts"), source);
    const base = "../../../..";
    const shims: Record<string, string> = {
      "amounts.mts": `export { integer, u64 } from "${base}/lib/transactions/amounts.mts";`,
      "jupiter-recovery.mts": `export { initialRecoveryProgress } from "${base}/lib/transactions/jupiter-recovery.mts";
        export type { RecoveryProgress, RecoveryTarget } from "${base}/lib/transactions/jupiter-recovery.mts";`,
      "mainnet-canary.mts": `export { canaryPolicy, liveCanaryProfile } from "${base}/lib/transactions/mainnet-canary.mts";
        export type { CanaryOrder, CanaryBalance, GeneralCanaryOrder } from "${base}/lib/transactions/mainnet-canary.mts";`,
      "investment-execution-policy.mts": `export { checkExecutionOrder, withinInvestmentAuthorization } from "${base}/lib/transactions/investment-execution-policy.mts";
        export type { ParentInvestmentAuthorization, InvestmentExecutionPolicy } from "${base}/lib/transactions/investment-execution-policy.mts";`,
      "intent.mts": `export type { IntentStatus } from "${base}/lib/transactions/intent.mts";`,
      "jupiter-adapter.mts": `export type { ExecuteResult } from "${base}/lib/transactions/jupiter-adapter.mts";`,
      "wire.mts": `export { decodeV0Transaction } from "${base}/lib/transactions/wire.mts";`,
      "reconciliation.mts": `export { digest } from "${base}/lib/transactions/reconciliation.mts";`,
      "canary-review-diagnostics.mts": `export { CanaryReviewFailure } from "${base}/lib/transactions/canary-review-diagnostics.mts";`,
    };
    for (const [name, body] of Object.entries(shims)) writeFileSync(join(writerDir, name), body);
    writeFileSync(join(portfolioDir, "networks.mts"), `export { walletNetworks } from "${base}/lib/portfolio/networks.mts";`);
    const admin = postgres({ host, port: 5432, database: "postgres", user: "debro_fixture", password: "", ssl: false, onnotice() {} });
    await admin`DROP DATABASE IF EXISTS debro_legacy_fixture WITH (FORCE)`;
    await admin`CREATE DATABASE debro_legacy_fixture`;
    const legacy = postgres({ host, port: 5432, database: "debro_legacy_fixture", user: "debro_fixture", password: "",
      ssl: false, max: 4, onnotice() {} });
    try {
      const migration = await legacy.reserve();
      try {
        for (const name of ["0001_transaction_journal", "0002_offline_investment_lifecycle", "0003_mainnet_readiness",
          "0004_canary_investment_lifecycle", "0005_general_canary_execution", "0006_replace_unsubmitted_continuations",
          "0007_jupiter_main_quota"]) await migration.unsafe(await readFile(new URL(`../db/migrations/${name}.sql`, import.meta.url), "utf8"));
      } finally {
        migration.release();
      }
      const appId = "legacy-fixture";
      await legacy`INSERT INTO debro_transactions.canary_environment VALUES ('gecko-mainnet', ${walletNetworks.mainnet.genesis}, ${appId})`;
      const time = now;
      const original = await import(pathToFileURL(join(writerDir, "canary-storage.mts")).href) as typeof import("../lib/transactions/canary-storage.mts");
      const writer = await original.openCanaryStorage(legacy, appId, () => time);
      const transaction = packet(baseMessage);
      const effects = { balanceEffectCommitment: digest("legacy-balance-effects"),
        cpiCommitment: digest("legacy-cpi"), feeLamports: "5159" };
      const evidence = { environment: "gecko-mainnet", network: "mainnet", userId: "legacy-owner", sessionId: "legacy-session",
        wallet: taker, expiresAt: now + 60_000, slot: "200", observedAt: now };
      const order = {
        evidence, expiresAt: now + 30_000, direction: "buy", assetId: "aaplx", inputAtoms: "1000000",
        outputAtoms: "286420", minimumOutputAtoms: "286420",
        display: { input: "1", output: "0.00286420", minimum: "0.00286420", orderPrice: "349.14",
          tradingRate: "0.001", additionalFees: "0", totalSettlement: "1" },
        orderCosts: { signature: { payer: "market-maker", lamports: "5000" },
          priority: { payer: "market-maker", lamports: "159" }, rent: { payer: "market-maker", lamports: "1559560" } },
        slippageBps: 0, priceImpactPercent: 0.1,
        terms: { network: "mainnet", direction: "buy", assetMint: canaryAsset.mint, assetDecimals: canaryAsset.decimals,
          inputAtoms: "1000000", expectedOutputAtoms: "286420", minimumOutputAtoms: "286420",
          quantityScale: { numerator: "1", denominator: "1" },
          effectivePrice: { numerator: "1", denominator: "1" },
          costs: { tradingRateBps: 1, userPayableAdditionalLamports: "0" } },
        spendAccount: input.ata, providerRequestId: "legacy-request", transaction,
        inspection: { messageCommitment: digest("legacy-message"), blockhashSlot: "200",
          providerLastValidBlockHeight: null, simulation: { status: "verified", effects } },
        profile: "mainnet-jupiterz-sponsored-v1", policy: canaryPolicy.version, eligibleForExecution: false,
      } as unknown as Parameters<typeof writer.saveReview>[0];
      const balance = { environment: "gecko-mainnet", network: "mainnet", userId: "legacy-owner",
        sessionId: "legacy-session", wallet: taker, observedAt: now, expiresAt: now + 60_000, slot: "200",
        usdc: { account: input.ata, atoms: "10000000", availableAtoms: "10000000" },
        xstock: { account: output.ata, atoms: "0", availableAtoms: "0" },
      } as unknown as Parameters<typeof writer.reserveApproved>[3];
      const owner = { userId: "legacy-owner", sessionId: "legacy-session", wallet: taker };
      const review = await writer.saveReview(order, "legacy-purchase");
      await writer.reserveApproved(owner, review.operationId, review.commitment, balance, now + 60_000);
      await writer.startSigning(owner, review.operationId, review.commitment);
      const slots = [null, "1".repeat(64)];
      await writer.claimSubmission(owner, review.operationId, review.commitment, slots);
      // The genuine pre-cutover recovery target is the one the original
      // reconcile derives from the stored row, not a test-invented shorthand.
      const legacySignature = "5".repeat(88);
      const target = { wallet: taker, originalTransaction: transaction, submittedSlots: slots,
        firstSlot: "200", lastSlot: "18446744073709551615",
        messageCommitment: order.inspection.messageCommitment,
        balanceEffectCommitment: effects.balanceEffectCommitment,
        cpiCommitment: effects.cpiCommitment, feeLamports: effects.feeLamports };
      const recovery = { ...target, lastSlot: String(BigInt(target.firstSlot) + BigInt(1024)) };
      await writer.recoveryProgress(review.operationId, recovery);
      const checkpointProgress = { before: null,
        candidate: { signature: legacySignature, slot: "200", economics: "unverified" as const },
        attempts: 1, retryAt: 0, status: "scanned" as const };
      assert.equal(await writer.checkpointRecovery(review.operationId, recovery, 0, checkpointProgress), true);
      const [storedReview] = await legacy`SELECT commitment, payload FROM debro_transactions.canary_reviews WHERE id = ${review.operationId}`;
      const [storedIntent] = await legacy`SELECT payload_hash, approval, attempt_id, bounds, effect_commitment, account_commitment,
        message_commitment FROM debro_transactions.intents WHERE id = ${review.operationId}`;
      assert.equal(storedIntent.approval.commitment, storedReview.commitment);
      assert.equal(storedIntent.payload_hash, storedReview.commitment);
      // A second genuine row is already terminal before the cutover. It has no
      // D4-R.3 receipt because the migration never fabricates terminal evidence.
      const historicalWallet = key(4);
      const historicalOwner = { userId: "legacy-owner", sessionId: "legacy-session", wallet: historicalWallet };
      const historicalOrder = {
        ...order, evidence: { ...evidence, wallet: historicalWallet }, providerRequestId: "legacy-request-finalized",
        inspection: { ...(order as unknown as { inspection: Record<string, unknown> }).inspection,
          messageCommitment: digest("legacy-message-finalized") },
      } as unknown as typeof order;
      const historicalBalance = { ...(balance as Record<string, unknown>), wallet: historicalWallet } as unknown as typeof balance;
      const historicalReview = await writer.saveReview(historicalOrder, "legacy-finalized-purchase");
      await writer.reserveApproved(historicalOwner, historicalReview.operationId, historicalReview.commitment,
        historicalBalance, now + 60_000);
      await writer.startSigning(historicalOwner, historicalReview.operationId, historicalReview.commitment);
      const historicalSlots = ["2".repeat(88), "3".repeat(88)];
      await writer.claimSubmission(historicalOwner, historicalReview.operationId, historicalReview.commitment, historicalSlots);
      const [historicalIntent] = await legacy`SELECT approval, attempt_id FROM debro_transactions.intents
        WHERE id = ${historicalReview.operationId}`;
      const historicalRecovery = { wallet: historicalWallet, originalTransaction: transaction,
        submittedSlots: historicalSlots, firstSlot: "200", lastSlot: "1224" };
      await writer.recoveryProgress(historicalReview.operationId, historicalRecovery);
      const historicalReconciliation = { kind: "finalized-success" as const, signature: historicalSlots[0],
        slot: "200", inputDebitAtoms: "1000000", outputCreditAtoms: "143210" };
      assert.equal(await writer.settle(historicalReview.operationId, historicalIntent.attempt_id,
        historicalSlots[0], null, historicalRecovery, 0, historicalReconciliation), true);
      // Forward-only cutover: the Owner applies the new schema and explicitly
      // authenticates this frozen original row. Nothing is inferred from shape.
      const cutover = await legacy.reserve();
      try {
        await cutover.unsafe(await readFile(new URL("../db/migrations/0008_canary_consent_provenance.sql", import.meta.url), "utf8"));
      } finally {
        cutover.release();
      }
      // A pre-D4-R.3 row starts unverified and cannot be relabeled as legacy
      // without the Owner's provenance record.
      await assert.rejects(legacy`UPDATE debro_transactions.canary_reviews SET format = 'legacy' WHERE id = ${review.operationId}`,
        /requires Owner cutover from unverified history/u);
      const importLegacy = async (operationId: string,
        checkpoint: { target: Parameters<typeof legacy.json>[0]; revision: number } | null) => {
        const [reviewRow] = await legacy`SELECT to_jsonb(r) AS record FROM debro_transactions.canary_reviews r WHERE r.id = ${operationId}`;
        const [intentRow] = await legacy`SELECT to_jsonb(i) AS record FROM debro_transactions.intents i WHERE i.id = ${operationId}`;
        const snapshot = { version: "canary-legacy-snapshot-v1", review: reviewRow.record, intent: intentRow.record };
        await legacy`
          INSERT INTO debro_transactions.canary_legacy_provenance (environment, operation_id, writer_revision, source_digest,
            original_review_commitment, original_approval_commitment, original_intent_hash, original_checkpoint,
            checkpoint_commitment, checkpoint_revision, original_snapshot, snapshot_commitment, imported_at_ms, imported_by)
          VALUES ('gecko-mainnet', ${operationId}, ${manifest.sourceCommit}, ${manifest.sha256},
            ${reviewRow.record.commitment}, ${intentRow.record.approval.commitment}, ${intentRow.record.payload_hash},
            ${checkpoint ? legacy.json(checkpoint.target) : null},
            ${checkpoint ? canonicalDigest(checkpoint.target) : null}, ${checkpoint?.revision ?? null},
            ${legacy.json(snapshot)}, ${canonicalDigest(snapshot)}, ${now}, 'owner-cutover')
        `;
        await legacy`UPDATE debro_transactions.canary_reviews SET format = 'legacy' WHERE id = ${operationId}`;
      };
      await importLegacy(review.operationId, { target: recovery, revision: 1 });
      await importLegacy(historicalReview.operationId, null);
      const current = await openCanaryStorage(legacy, appId, () => time);
      // An operation that was already terminal before the cutover is readable
      // as history without being re-executed or re-settled.
      const historical = await current.operation(historicalOwner, historicalReview.operationId);
      assert.equal(historical.status, "finalized");
      assert.deepEqual(historical.reconciliation, historicalReconciliation);
      assert.deepEqual(historical.approval, historicalIntent.approval);
      const [historicalReceipt] = await legacy`SELECT count(*)::int AS count
        FROM debro_transactions.canary_finalized_receipts WHERE operation_id = ${historicalReview.operationId}`;
      assert.equal(historicalReceipt.count, 0);
      assert.equal(await current.heldAtoms({ environment: "gecko-mainnet", network: "mainnet", account: input.ata,
        observedAt: time + 1 }), "1000000");
      const recovered = await current.operation({ userId: owner.userId, wallet: taker }, review.operationId);
      assert.equal(recovered.status, "pending");
      assert.equal(recovered.attempt_id, storedIntent.attempt_id);
      // The Owner-authenticated checkpoint is adopted exactly, not recreated
      // from the modern writer: same target, monotonic revision and progress.
      const adopted = await current.recoveryProgress(review.operationId, recovery);
      assert.deepEqual(adopted, { revision: 1, progress: checkpointProgress });
      await assert.rejects(current.recoveryProgress(review.operationId, { ...recovery, lastSlot: "1225" }),
        /recovery-target-conflict/u);
      assert.equal(await current.checkpointRecovery(review.operationId, recovery, 0, checkpointProgress), false);
      const reconciliation = { kind: "finalized-success" as const, signature: legacySignature, slot: "200",
        inputDebitAtoms: "1000000", outputCreditAtoms: "286420",
        userNetworkLamports: "5000", userSetupLamports: "1559560" };
      // The cutover preserves the original consent, bounds and costs no matter
      // what the recovery outcome is.
      const [afterReview] = await legacy`SELECT commitment, payload FROM debro_transactions.canary_reviews WHERE id = ${review.operationId}`;
      const [afterIntent] = await legacy`SELECT approval, bounds, effect_commitment, account_commitment, message_commitment
        FROM debro_transactions.intents WHERE id = ${review.operationId}`;
      assert.equal(afterReview.commitment, storedReview.commitment);
      assert.deepEqual(afterReview.payload, storedReview.payload);
      assert.deepEqual(afterIntent, { approval: storedIntent.approval, bounds: storedIntent.bounds,
        effect_commitment: storedIntent.effect_commitment, account_commitment: storedIntent.account_commitment,
        message_commitment: storedIntent.message_commitment });
      await t.test("the authenticated checkpoint settles the finalized 286,420-atom purchase",
        async () => {
          // The frozen target and its jsonb checkpoint are the same value but
          // serialize in different key order; settle compares canonical digests.
          const [checkpointRow] = await legacy`SELECT original_checkpoint
            FROM debro_transactions.canary_legacy_provenance WHERE operation_id = ${review.operationId}`;
          assert.equal(canonicalDigest(recovery), canonicalDigest(checkpointRow.original_checkpoint));
          assert.notEqual(digest(recovery), digest(checkpointRow.original_checkpoint));
          assert.equal(await current.settle(review.operationId, storedIntent.attempt_id, null, null, recovery, 1,
            reconciliation), true);
          // A settled operation cannot be settled twice.
          assert.equal(await current.settle(review.operationId, storedIntent.attempt_id, null, null, recovery, 1,
            reconciliation), false);
          const finalized = await current.operation({ userId: owner.userId, wallet: taker }, review.operationId);
          assert.equal(finalized.status, "finalized");
          assert.deepEqual(finalized.reconciliation, reconciliation);
          const [receipt] = await legacy`SELECT attempt_id, signature, slot, state, input_debit, output_credit,
            user_network_lamports, user_setup_lamports FROM debro_transactions.canary_finalized_receipts
            WHERE operation_id = ${review.operationId}`;
          assert.deepEqual(receipt, { attempt_id: storedIntent.attempt_id, signature: legacySignature, slot: "200",
            state: "finalized-success", input_debit: "1000000", output_credit: "286420",
            user_network_lamports: "5000", user_setup_lamports: "1559560" });
        });
      // The production settlement above now finalizes the purchase. Keep the
      // ledger usable for the subsequent managed sale even if a future path
      // leaves the purchase pending, without duplicating terminal evidence.
      await legacy.begin(async tx => {
        await tx`UPDATE debro_transactions.intents SET status = 'finalized', reservation = 'settled',
          settled_day = ${new Date(time).toISOString().slice(0, 10)}, signature = ${reconciliation.signature},
          reconciliation = ${tx.json(reconciliation)} WHERE id = ${review.operationId} AND status <> 'finalized'`;
        await tx`INSERT INTO debro_transactions.canary_finalized_receipts (environment, operation_id, attempt_id,
          signature, slot, state, input_debit, output_credit, user_network_lamports, user_setup_lamports,
          reconciliation, recorded_at_ms)
          VALUES ('gecko-mainnet', ${review.operationId}, ${storedIntent.attempt_id}, ${reconciliation.signature},
            ${reconciliation.slot}, ${reconciliation.kind}, ${reconciliation.inputDebitAtoms},
            ${reconciliation.outputCreditAtoms}, ${reconciliation.userNetworkLamports},
            ${reconciliation.userSetupLamports}, ${tx.json(reconciliation)}, ${time})
          ON CONFLICT (operation_id) DO NOTHING`;
      });
      assert.equal((await current.operation({ userId: owner.userId, wallet: taker }, review.operationId)).status, "finalized");
      // A managed sale in the same ledger, after the historical purchase.
      const salePolicy = { ...proposedInvestmentPolicy, approved: true, saleRequiresCampaignPurchase: false };
      const saleFixture = planningFixture({ executionPolicy: salePolicy, sell: true, existing: true, managed: true,
        avoidSponsoredFallback: true, nativeBalance: 3_000_000, quotedOutput: "2000000", platformFeeBps: 10, sharedRoute: true });
      saleFixture.advance(2_100);
      const walletToken = "synthetic-session";
      const saleOwner = { userId: saleFixture.config.ownerId, sessionId: "fixture", wallet: taker };
      const saleStorage = await openCanaryStorage(legacy, appId, saleFixture.now);
      const saleService = createCanaryInvestment(saleFixture.config, saleFixture.makeReader(saleStorage.heldAtoms),
        saleStorage, saleFixture.rpc, async () => ({ kind: "ambiguous", reason: "timeout" }), saleFixture.now);
      const saleOrder = await saleService.prepareReview(walletToken, taker, "sell", "286420");
      const saleReview = await saleStorage.saveReview(saleOrder, "legacy-ledger-managed-sale");
      saleFixture.setSimulationVariation(BigInt(1000));
      await saleService.approve(walletToken, taker, saleReview.operationId, saleReview.commitment);
      const signing = await saleService.startSigning(walletToken, taker, saleReview.operationId);
      const signedBytes = Buffer.from(signing.transaction, "base64");
      const decoded = decodeV0Transaction(signing.transaction);
      sign(null, decoded.messageBytes, fixtureKey(2)).copy(signedBytes, 1 + 64 * decoded.signers.indexOf(taker));
      await saleService.submit(walletToken, taker, saleReview.operationId, signedBytes.toString("base64"));
      saleFixture.setSimulationVariation(BigInt(0));
      await saleFixture.land(signing.transaction, signedBytes.toString("base64"), BigInt(2000));
      for (let i = 0; i < 3; i++) await saleService.reconcile(walletToken, taker, saleReview.operationId);
      const sold = await saleStorage.operation(saleOwner, saleReview.operationId);
      assert.equal(sold.status, "finalized");
      assert.equal(sold.reconciliation?.inputDebitAtoms, "286420");
      assert.equal(sold.reconciliation?.outputCreditAtoms, "1998999");
      const [saleIntent] = await legacy`SELECT reservation FROM debro_transactions.intents WHERE id = ${saleReview.operationId}`;
      const [saleReceipts] = await legacy`SELECT count(*)::integer AS count FROM debro_transactions.canary_finalized_receipts
        WHERE operation_id = ${saleReview.operationId}`;
      assert.equal(saleIntent.reservation, "settled");
      assert.equal(saleReceipts.count, 1);
      // Legacy provenance never authorizes a new reservation, signature or dispatch.
      await assert.rejects(current.startSigning(owner, review.operationId, review.commitment), /legacy-review-not-authorizing/u);
      await assert.rejects(current.reserveApproved(owner, review.operationId, review.commitment, balance, now + 60_000),
        /legacy-review-not-authorizing/u);
      // Append-only provenance cannot be rewritten by the runtime.
      await assert.rejects(legacy`UPDATE debro_transactions.canary_legacy_provenance SET imported_by = 'runtime'
        WHERE operation_id = ${review.operationId}`, /append-only/u);
    } finally {
      await legacy.end({ timeout: 1 });
      await admin`DROP DATABASE IF EXISTS debro_legacy_fixture WITH (FORCE)`;
      await admin.end({ timeout: 1 });
      rmSync(runtime, { recursive: true, force: true });
    }
  });

  await t.test("zero-native funding and purchase share a constrained quote budget and dispatch once per authorized leg", async sub => {
    const flow = await setup({ managed: true, avoidSponsoredFallback: true, requestCapacity: 10 });
    const { service, owner, review, fixture, walletToken, storage } = flow;
    assert.equal(review.execution?.kind, "funding");
    await assert.rejects(service.continueInvestment(walletToken, taker, review.operationId, "early"), /continuation-unavailable/u);
    const funding = await flow.signReview(review);
    assert.equal(flow.dispatches(), 1);
    assert.equal((await storage.operation(owner, review.operationId)).status, "pending");
    await assert.rejects(service.continueInvestment(walletToken, taker, review.operationId, "pending"), /continuation-unavailable/u);
    const competing = await storage.saveReview(flow.order, "duplicate-funding");
    assert.notEqual(competing.commitment, review.commitment);
    await assert.rejects(service.approve(walletToken, taker, competing.operationId, review.commitment), /changed-canary-review/u);
    await assert.rejects(service.approve(walletToken, taker, competing.operationId, competing.commitment), /policy_campaign_unresolved/u);
    const secondConnection = connect();
    sub.after(() => secondConnection.end());
    const restarted = await openCanaryStorage(secondConnection, "fixture", fixture.now);
    const resumed = flow.build(restarted);
    await fixture.land(funding.packet, funding.signed, BigInt(0), true);
    fixture.advance(100);
    assert.equal((await resumed.reconcile(walletToken, taker, review.operationId)).stage, "funding-pending");
    fixture.advance(2100);
    // Bounded history discovery can take a separate poll from evidence settlement.
    let stage;
    for (let i = 0; i < 3; i++) stage = (await resumed.reconcile(walletToken, taker, review.operationId)).stage;
    assert.equal(stage, "funding-finalized");
    fixture.advance(1);
    const actual = (await restarted.operation(owner, review.operationId)).reconciliation!;
    assert.equal(actual.inputDebitAtoms, flow.order.inputAtoms);
    assert.notEqual(actual.inputDebitAtoms, "150000");
    assert.ok(BigInt(actual.outputCreditAtoms!) > BigInt(2_209_800));
    assert.equal(await restarted.heldAtoms({ environment: "gecko-mainnet", network: "mainnet",
      account: input.ata, observedAt: fixture.now() }), String(BigInt(10_000_000) - BigInt(actual.inputDebitAtoms!)));
    const d4aSale = planningFixture({ executionPolicy: d4aInvestmentPolicy, sell: true, existing: true, quotedOutput: "2000000" });
    d4aSale.advance(2_101);
    const d4a = flow.build(restarted, d4aSale);
    const d4aReview = await restarted.saveReview(await d4a.prepareReview(walletToken, taker, "sell", "100"), "d4a-with-prior-funding-hold");
    await assert.rejects(d4a.approve(walletToken, taker, d4aReview.operationId, d4aReview.commitment), /unresolved-canary-campaign/u);
    const next = await resumed.continueInvestment(walletToken, taker, review.operationId, "fresh", true);
    assert.equal(next.execution?.kind, "investment");
    assert.ok(fixture.calls.length <= 10);
    sub.diagnostic(`Funding and subsequent purchase made ${fixture.calls.length} fixture order GETs within ten available slots.`);
    assert.equal(next.terms.inputAtoms, String(BigInt(10_000_000) - BigInt(actual.inputDebitAtoms!)));
    assert.notEqual(next.messageCommitment, review.messageCommitment);
    assert.ok("continuationApproved" in next && next.continuationApproved);
    const [journal] = await sql`SELECT approval FROM debro_transactions.intents WHERE id = ${next.operationId}`;
    assert.equal(journal.approval.origin.kind, "parent-investment");
    assert.equal(journal.approval.origin.id, review.operationId);
    assert.equal(journal.approval.origin.commitment, review.commitment);
    const purchase = await flow.signReview(next, true);
    await assert.rejects(resumed.continueInvestment(walletToken, taker, review.operationId, "uncertain"), /continuation-unavailable/u);
    assert.equal(flow.dispatches(), 2);
    await fixture.land(purchase.packet, purchase.signed, BigInt(1500));
    assert.equal((await resumed.reconcile(walletToken, taker, next.operationId)).stage, "investment-finalized");
    const result = (await restarted.operation(owner, next.operationId)).reconciliation!;
    assert.equal(result.outputCreditAtoms, "2800500");
    assert.equal(BigInt(result.inputDebitAtoms!) + BigInt(actual.inputDebitAtoms!), BigInt(10_000_000));
    await assert.rejects(resumed.continueInvestment(walletToken, taker, review.operationId, "duplicate"), /continuation-unavailable/u);
  });

  await t.test("decline after funding preserves credit and prevents another purchase/funding leg", async () => {
    const flow = await setup({ managed: true, avoidSponsoredFallback: true });
    const { fixture, review, service, storage, owner, walletToken } = flow;
    const funding = await flow.signReview(review);
    await fixture.land(funding.packet, funding.signed, BigInt(0), true);
    for (let i = 0; i < 2; i++) await service.reconcile(walletToken, taker, review.operationId);
    const row = await storage.operation(owner, review.operationId);
    assert.equal(row.status, "finalized");
    fixture.advance(1);
    fixture.rejectPurchase(true);
    await assert.rejects(service.continueInvestment(walletToken, taker, review.operationId, "provider-unavailable"));
    assert.equal((await service.reconcile(walletToken, taker, review.operationId)).stage, "funding-finalized");
    fixture.rejectPurchase(false);
    fixture.changeSession();
    const denied = await service.continueInvestment(walletToken, taker, review.operationId, "different-session", true);
    assert.equal("continuationApproved" in denied, false);
    await assert.rejects(service.startSigning(walletToken, taker, denied.operationId), /signing-unavailable/u);
    await assert.rejects(service.continueInvestment(walletToken, key(44), review.operationId, "wrong-wallet", true));
    const next = await service.continueInvestment(walletToken, taker, review.operationId, "decline");
    assert.equal((await service.cancelInvestment(walletToken, taker, review.operationId)).status, "partial-completion");
    assert.equal((await service.reconcile(walletToken, taker, review.operationId)).stage, "partial-completion");
    assert.equal((await storage.operation(owner, review.operationId)).reconciliation?.outputCreditAtoms, row.reconciliation?.outputCreditAtoms);
    await assert.rejects(service.approve(walletToken, taker, next.operationId, next.commitment),
      /policy_campaign_|investment-continuation-unauthorized/u);
    assert.equal(flow.dispatches(), 1);
  });

  await t.test("decline verifies child consent before releasing it", async () => {
    const flow = await setup({ managed: true, avoidSponsoredFallback: true, longWindow: true });
    const { fixture, review, service, walletToken } = flow;
    const funding = await flow.signReview(review);
    await fixture.land(funding.packet, funding.signed, BigInt(0), true);
    for (let i = 0; i < 2; i++) await service.reconcile(walletToken, taker, review.operationId);
    fixture.advance(1);
    const next = await service.continueInvestment(walletToken, taker, review.operationId, "decline-child", true);
    assert.ok("continuationApproved" in next && next.continuationApproved);
    // The child review is mutable storage; breaking it must fail closed before
    // the release, not release first and verify afterwards.
    await sql`UPDATE debro_transactions.canary_reviews SET payload = jsonb_set(payload, '{slippageBps}', '99')
      WHERE id = ${next.operationId}`;
    await assert.rejects(service.cancelInvestment(walletToken, taker, review.operationId), /changed-canary-approval/u);
    const [child] = await sql`SELECT status, reservation FROM debro_transactions.intents WHERE id = ${next.operationId}`;
    assert.deepEqual(child, { status: "prepared", reservation: "held" });
    const [parent] = await sql`SELECT reconciliation FROM debro_transactions.intents WHERE id = ${review.operationId}`;
    assert.equal(parent.reconciliation?.partial, undefined);
  });

  await t.test("decline verifies funding consent before mutating", async () => {
    const flow = await setup({ managed: true, avoidSponsoredFallback: true, longWindow: true });
    const { fixture, review, service, walletToken } = flow;
    const funding = await flow.signReview(review);
    await fixture.land(funding.packet, funding.signed, BigInt(0), true);
    for (let i = 0; i < 2; i++) await service.reconcile(walletToken, taker, review.operationId);
    fixture.advance(1);
    await sql`UPDATE debro_transactions.canary_reviews SET payload = jsonb_set(payload, '{slippageBps}', '99')
      WHERE id = ${review.operationId}`;
    await assert.rejects(service.cancelInvestment(walletToken, taker, review.operationId), /investment-continuation-unavailable/u);
    const [parent] = await sql`SELECT reconciliation FROM debro_transactions.intents WHERE id = ${review.operationId}`;
    assert.equal(parent.reconciliation?.partial, undefined);
  });

  await t.test("expired unsubmitted review and approval can be replaced without repeating funding", async () => {
    const flow = await setup({ managed: true, avoidSponsoredFallback: true, longWindow: true });
    const { fixture, review, service, storage, owner, walletToken } = flow;
    const funding = await flow.signReview(review);
    await fixture.land(funding.packet, funding.signed, BigInt(0), true);
    for (let i = 0; i < 2; i++) await service.reconcile(walletToken, taker, review.operationId);
    fixture.advance(1);
    const unsigned = await service.continueInvestment(walletToken, taker, review.operationId, "unapproved");
    fixture.advance(30_000);
    await assert.rejects(service.approve(walletToken, taker, unsigned.operationId, unsigned.commitment));
    fixture.replaceManagedOrder();
    const first = await service.continueInvestment(walletToken, taker, review.operationId, "first-child", true);
    assert.ok("continuationApproved" in first && first.continuationApproved);
    await service.startSigning(walletToken, taker, first.operationId);
    fixture.advance(30_000);
    fixture.replaceManagedOrder();
    const replacement = await service.continueInvestment(walletToken, taker, review.operationId, "replacement", true);
    assert.ok("continuationApproved" in replacement && replacement.continuationApproved);
    assert.notEqual(first.messageCommitment, replacement.messageCommitment);
    assert.equal(await storage.unresolved(owner), replacement.operationId);
    assert.equal((await storage.operation(owner, first.operationId)).status, "expired");
    await assert.rejects(service.startSigning(walletToken, taker, first.operationId));
    assert.equal(flow.dispatches(), 1);
  });

  await t.test("direct user-funded managed buy records setup, fees and actual output", async () => {
    const flow = await setup({ managed: true, nativeBalance: 3_000_000, avoidSponsoredFallback: true });
    const { fixture, review, storage, owner, walletToken } = flow;
    assert.equal(review.execution?.kind, "direct");
    const signed = await flow.signReview(review);
    await fixture.land(signed.packet, signed.signed, -BigInt(1));
    const disabled = () => createCanaryInvestment({ ...fixture.config, capabilities: {
      ...fixture.config.capabilities, orders: false, approval: false, reservations: false, signing: false, execution: false,
    } }, fixture.makeReader(storage.heldAtoms), storage, fixture.rpc, async () => {
      assert.fail("recovery must never dispatch");
    }, fixture.now);
    const results = await Promise.all([disabled(), disabled()].map(instance => instance.reconcile(walletToken, taker, review.operationId)));
    assert.deepEqual(results.map(result => result.status), ["finalized", "finalized"]);
    const row = await storage.operation(owner, review.operationId);
    assert.match(JSON.stringify(row.reconciliation), /"userSetupLamports":"1559560"/u);
    assert.match(JSON.stringify(row.reconciliation), /"userNetworkLamports":"5000"/u);
    assert.equal(row.reconciliation?.outputCreditAtoms, "2798999");
    const [reservation] = await sql`SELECT reservation FROM debro_transactions.intents WHERE id = ${review.operationId}`;
    assert.equal(reservation.reservation, "settled");
    assert.equal(await storage.heldAtoms({ environment: "gecko-mainnet", network: "mainnet", account: input.ata,
      observedAt: fixture.now() + 1 }), "0");
    assert.equal((await disabled().reconcile(walletToken, taker, review.operationId)).status, "finalized");
    assert.equal(flow.dispatches(), 1);
  });

  await t.test("direct user-funded managed order stays held when finalized credit is below the approved floor", async () => {
    const flow = await setup({ managed: true, nativeBalance: 3_000_000, avoidSponsoredFallback: true });
    const { fixture, review, service, storage, owner, walletToken } = flow;
    assert.equal(review.execution?.kind, "direct");
    const signed = await flow.signReview(review);
    await fixture.land(signed.packet, signed.signed, -BigInt(50_000));
    assert.equal((await service.reconcile(walletToken, taker, review.operationId)).stage, "recovery-required");
    assert.equal((await storage.operation(owner, review.operationId)).status, "pending");
    assert.equal(await storage.heldAtoms({ environment: "gecko-mainnet", network: "mainnet", account: input.ata, observedAt: fixture.now() }), "10000000");
  });

  await t.test("direct sponsored RFQ settles through the same journal", async () => {
    const flow = await setup({ existing: true });
    const { fixture, review, service, owner, storage, walletToken } = flow;
    assert.equal(flow.order.profile, "jupiterz-investment-v0");
    const signed = await flow.signReview(review);
    await fixture.land(signed.packet, signed.signed);
    for (let i = 0; i < 2; i++) await service.reconcile(walletToken, taker, review.operationId);
    assert.equal((await storage.operation(owner, review.operationId)).status, "finalized");
  });
  await t.test("direct managed sale binds scaled units to available raw shares", async () => {
    const flow = await setup({ sell: true, managed: true, existing: true, nativeBalance: 3_000_000, avoidSponsoredFallback: true });
    const { fixture, review, service, owner, storage, walletToken } = flow;
    assert.equal(review.terms.direction, "sell");
    assert.equal(review.terms.inputAtoms, "10000000");
    assert.equal(review.terms.display.input, "0.1");
    await assert.rejects(service.prepareReview(walletToken, taker, "sell", "10000001"));
    const signed = await flow.signReview(review);
    await fixture.land(signed.packet, signed.signed, BigInt(100));
    await service.reconcile(walletToken, taker, review.operationId);
    const result = await storage.operation(owner, review.operationId);
    assert.equal(result.status, "finalized");
    assert.equal(result.reconciliation?.inputDebitAtoms, "10000000");
    assert.equal(result.reconciliation?.outputCreditAtoms, "2799100");
  });

  await t.test("custom 500 bps is bound through review, reservation, signing and submission", async () => {
    const flow = await setup({ managed: true, nativeBalance: 3_000_000, avoidSponsoredFallback: true }, "10000000",
      { mode: "custom", bps: 500 });
    const { fixture, review, storage, owner, walletToken } = flow;
    assert.equal(review.slippage?.mode, "custom");
    assert.equal(review.slippage?.mode === "custom" ? review.slippage.bps : undefined, 500);
    // The provider returned the exact requested 500 bps, which the Auto
    // 100 bps ceiling would reject at reservation.
    assert.equal(review.presentation?.returnedSlippageBps, 500);
    // Same idempotency key with a different setting cannot reuse this review.
    await assert.rejects(storage.saveReview(flow.order, "first-exact-review"), /review_idempotency_conflict/u);
    const concurrent = await Promise.all([
      storage.saveReview(flow.order, "concurrent-custom", { mode: "custom", bps: 500 }),
      storage.saveReview(flow.order, "concurrent-custom", { mode: "custom", bps: 500 }),
    ]);
    assert.equal(concurrent[0].operationId, concurrent[1].operationId);
    await assert.rejects(storage.saveReview(flow.order, "concurrent-custom", { mode: "custom", bps: 250 }),
      /review_idempotency_conflict/u);
    const signed = await flow.signReview(review);
    const [row] = await sql`SELECT approval FROM debro_transactions.intents WHERE id = ${review.operationId}`;
    assert.equal(row.approval.terms.slippage.mode, "custom");
    assert.equal(row.approval.terms.slippage.bps, 500);
    assert.equal(flow.dispatches(), 1);
    await fixture.land(signed.packet, signed.signed, BigInt(0));
    for (let i = 0; i < 2; i++) await flow.service.reconcile(walletToken, taker, review.operationId);
    assert.equal((await storage.operation(owner, review.operationId)).status, "finalized");
  });

  await t.test("D4-A authorization revision is bound and revalidated from durable evidence", async () => {
    const executionPolicy = d4aInvestmentPolicy;
    const flow = await setup({ executionPolicy, managed: true, nativeBalance: 3_000_000, avoidSponsoredFallback: true },
      "1000000", { mode: "custom", bps: 500 });
    const { review, service, storage, walletToken } = flow;
    assert.equal(review.authorizationRevision, d4aAuthorization.version);
    assert.notEqual(d4aAuthorization.version, executionPolicy.version);
    const original = (await sql`SELECT payload FROM debro_transactions.canary_reviews WHERE id = ${review.operationId}`)[0].payload;
    assert.equal(original.authorization, d4aAuthorization.version);
    assert.equal(original.slippage.bps, 500);
    // A changed payload can never be paired with the original consent.
    await sql`UPDATE debro_transactions.canary_reviews SET payload = jsonb_set(payload, '{slippage,bps}', '501')
      WHERE id = ${review.operationId}`;
    await assert.rejects(service.approve(walletToken, taker, review.operationId, review.commitment), /changed-canary-review/u);
    // Once the payload's own digest is consistent, the stored value (not just
    // the HTTP parser) is range-checked at the durable boundary.
    const reseal = async (operationId: string) => {
      const [row] = await sql`SELECT payload FROM debro_transactions.canary_reviews WHERE id = ${operationId}`;
      const commitment = canonicalDigest({ reviewId: operationId, payload: row.payload });
      await sql`UPDATE debro_transactions.canary_reviews SET commitment = ${commitment} WHERE id = ${operationId}`;
      return commitment;
    };
    await assert.rejects(service.approve(walletToken, taker, review.operationId, await reseal(review.operationId)),
      /invalid-slippage-setting/u);
    // Custom without v2 provenance is not consent, even for a stored review.
    await sql`UPDATE debro_transactions.canary_reviews
      SET payload = jsonb_set(payload, '{slippage,bps}', '500') - 'authorization'
      WHERE id = ${review.operationId}`;
    const unversionedCustom = (await sql`SELECT payload FROM debro_transactions.canary_reviews WHERE id = ${review.operationId}`)[0].payload;
    assert.equal(unversionedCustom.authorization, undefined);
    await assert.rejects(service.approve(walletToken, taker, review.operationId, await reseal(review.operationId)),
      /policy_authorization/u);
    // A current row stripped of its provenance fields or relabeled as history
    // stays ineligible. Legacy provenance cannot be inferred from shape.
    const autoOrder = await service.prepareReview(walletToken, taker, "buy", "1000000", undefined, { mode: "auto" });
    const autoReview = await storage.saveReview(autoOrder, "historical-auto-review");
    await sql`UPDATE debro_transactions.canary_reviews SET payload = payload - 'authorization' - 'commitmentVersion'
      WHERE id = ${autoReview.operationId}`;
    await assert.rejects(service.approve(walletToken, taker, autoReview.operationId, autoReview.commitment),
      /changed-canary-review/u);
    const stripped = (await sql`SELECT payload FROM debro_transactions.canary_reviews WHERE id = ${autoReview.operationId}`)[0].payload;
    // A current review cannot be relabeled as history without the Owner's
    // forward-only cutover and provenance record.
    await assert.rejects(sql`UPDATE debro_transactions.canary_reviews
      SET commitment = ${canonicalDigest({ reviewId: autoReview.operationId, payload: stripped })}, format = 'legacy'
      WHERE id = ${autoReview.operationId}`, /requires Owner cutover/u);
    await assert.rejects(service.approve(walletToken, taker, autoReview.operationId, autoReview.commitment),
      /changed-canary-review|canary-legacy-provenance-required|legacy-review-not-authorizing/u);
    // The discriminator is forward-only: clean up instead of relabeling back.
    await sql`DELETE FROM debro_transactions.canary_reviews WHERE id = ${autoReview.operationId}`;
  });

  await t.test("D4-A claims one exact buy and one bounded sale using finalized raw acquisition", async () => {
    const executionPolicy = d4aInvestmentPolicy;
    const flow = await setup({ executionPolicy, managed: true, nativeBalance: 3_000_000, avoidSponsoredFallback: true,
      quotedOutput: "286420", simulatedCredit: 1000 }, "1000000");
    const { fixture, storage, service, review, owner, walletToken } = flow;
    assert.equal(flow.order.profile, "managed-swap-v0");
    const sale = planningFixture({ executionPolicy, sell: true, existing: true, quotedOutput: "2000000",
      managed: true, avoidSponsoredFallback: true, nativeBalance: 3_000_000, platformFeeBps: 10, sharedRoute: true });
    const exit = flow.build(storage, sale);
    const saleReview = async (amount: string, key: string, investment = exit) =>
      storage.saveReview(await investment.prepareReview(walletToken, taker, "sell", amount), key);
    const early = await saleReview("286420", "sale-before-acquisition");
    await assert.rejects(exit.approve(walletToken, taker, early.operationId, early.commitment), /policy_campaign_unresolved/u);
    const buy = await flow.signReview(review);
    assert.equal((await service.reconcile(walletToken, taker, review.operationId)).status, "pending");

    const otherPolicy = { ...proposedInvestmentPolicy, approved: true, saleRequiresCampaignPurchase: false };
    const other = flow.build(storage, planningFixture({ executionPolicy: otherPolicy, sell: true, existing: true, quotedOutput: "2000000" }));
    const crossVersion = await saleReview("286420", "other-version-sale", other);
    await assert.rejects(other.approve(walletToken, taker, crossVersion.operationId, crossVersion.commitment), /unresolved-canary-campaign/u);
    assert.equal(await storage.unresolved(owner), review.operationId);
    assert.equal(await storage.heldAtoms({ environment: "gecko-mainnet", network: "mainnet", account: input.ata,
      observedAt: fixture.now() }), "1000000");
    assert.equal(flow.dispatches(), 1);

    await fixture.land(buy.packet, buy.signed);
    fixture.advance(2_100);
    sale.advance(2_100);
    assert.equal((await service.reconcile(walletToken, taker, review.operationId)).status, "finalized");
    const purchase = (await storage.operation(owner, review.operationId)).reconciliation!;
    assert.equal(purchase.inputDebitAtoms, "1000000");
    assert.equal(purchase.outputCreditAtoms, "286420");
    const secondBuy = await storage.saveReview(flow.order, "second-purchase");
    await assert.rejects(service.approve(walletToken, taker, secondBuy.operationId, secondBuy.commitment), /policy_campaign_operations/u);
    const tooMany = await saleReview("286421", "sale-above-finalized");
    await assert.rejects(exit.approve(walletToken, taker, tooMany.operationId, tooMany.commitment), /policy_sell_volume/u);
    sale.setSimulationVariation(BigInt(1000));
    const signedSale = await flow.signReview(early, false, exit);
    const pendingSale = await storage.operation(owner, early.operationId);
    const [sealed] = await sql`SELECT projection FROM debro_transactions.canary_approval_seals
      WHERE review_id = ${early.operationId}`;
    const projection = sealed.projection;
    const simulation = projection.simulation as RefreshedSimulation;
    const managed = pendingSale.payload.execution!.verified.settlement.managed!;
    const approvalInput = { ...projection, terms: pendingSale.approval!.terms,
      reviewedManaged: managed } as ApprovalProjectionInput;
    verifyRefreshedSimulation(approvalInput, simulation);
    for (const altered of [
      { ...simulation, managed: undefined },
      { ...simulation, managed: { ...simulation.managed!, fee: { ...simulation.managed!.fee, platformRateBps: 9 } } },
      { ...simulation, managed: { ...simulation.managed!, feeDestination: key(22),
        fee: { ...simulation.managed!.fee, destination: key(22) } } },
      { ...simulation, managed: { ...simulation.managed!, platformFeeAtoms: "999999",
        grossOutputAtoms: String(BigInt(simulation.outputCreditAtoms) + BigInt(999999)) } },
    ]) assert.throws(() => verifyRefreshedSimulation(approvalInput, altered), /changed-canary-simulation-profile|altered-canary-simulation/u);
    assert.throws(() => verifyRefreshedSimulation({ ...approvalInput,
      terms: { ...approvalInput.terms, fee: undefined } }, simulation), /altered-canary-simulation/u);
    sale.setSimulationVariation(BigInt(0));
    await sale.land(signedSale.packet, signedSale.signed, BigInt(2000));
    let settlement: Parameters<typeof storage.settle> | undefined;
    const capture = flow.build({ ...storage, settle: async (...args) => { settlement = args; return false; } }, sale);
    for (let i = 0; i < 3 && !settlement; i++) await capture.reconcile(walletToken, taker, early.operationId);
    assert.ok(settlement);
    const [id, attempt, prior, reported, target, revision, reconciliation] = settlement;
    for (const fee of [undefined, { ...target.managed!.terms.fee!, platformRateBps: 9 },
      { ...target.managed!.terms.fee!, destination: key(22) }]) {
      await assert.rejects(reconcileManagedOrder(sale.rpc, { ...target,
        messageCommitment: projection.messageCommitment, balanceEffectCommitment: projection.effectCommitment,
        cpiCommitment: pendingSale.payload.execution!.verified.settlement.cpiCommitment,
        managed: { ...target.managed!, terms: { ...target.managed!.terms, fee } } }, reconciliation.signature),
      /unexpected-finalized-managed-effects/u);
    }
    for (const altered of [
      { ...target, managed: undefined },
      { ...target, managed: { ...target.managed!, terms: { ...target.managed!.terms, fee: undefined } } },
      { ...target, managed: { ...target.managed!, terms: { ...target.managed!.terms,
        fee: { ...target.managed!.terms.fee!, destination: key(22) } } } },
      { ...target, managed: { ...target.managed!, terms: { ...target.managed!.terms, inputAtoms: "1" } } },
      { ...target, managed: { ...target.managed!, plan: { ...target.managed!.plan, minimumOutputAtoms: "1" } } },
    ]) {
      // Even a matching checkpoint cannot replace the frozen consent.
      await sql`UPDATE debro_transactions.canary_recovery SET target_commitment = ${digest(altered)} WHERE id = ${id}`;
      assert.equal(await storage.settle(id, attempt, prior, reported, altered, revision, reconciliation), false);
      assert.equal((await storage.operation(owner, id)).status, "pending");
    }
    await sql`UPDATE debro_transactions.canary_recovery SET target_commitment = ${digest(target)} WHERE id = ${id}`;
    for (let i = 0; i < 3; i++) await exit.reconcile(walletToken, taker, early.operationId);
    const sold = await storage.operation(owner, early.operationId);
    assert.equal(sold.status, "finalized");
    assert.equal(sold.reconciliation?.inputDebitAtoms, purchase.outputCreditAtoms);
    assert.equal(sold.reconciliation?.outputCreditAtoms, "1998999");
    const [receipt] = await sql`SELECT count(*)::int AS count FROM debro_transactions.canary_finalized_receipts
      WHERE operation_id = ${early.operationId}`;
    assert.equal(receipt.count, 1);
    assert.equal(sold.reservation, "settled");
    const again = await saleReview("1", "second-sale");
    await assert.rejects(exit.approve(walletToken, taker, again.operationId, again.commitment), /policy_campaign_operations/u);
    assert.equal(flow.dispatches(), 2);
    assert.deepEqual([...(await sql`
      SELECT canary_policy, count(attempt_id)::int AS attempts,
        sum(CASE WHEN approval #>> '{terms,direction}' = 'buy' THEN spend_atoms
          ELSE (bounds->>'quotedOutputAtoms')::numeric END)::text AS turnover
      FROM debro_transactions.intents GROUP BY canary_policy
    `)], [{ canary_policy: executionPolicy.version, attempts: 2, turnover: "3000000" }]);
  });

  await t.test("D4-A managed sale rejects a below-minimum credit and an invalid debit without releasing the reservation", async () => {
    for (const [kind, variation, debit] of [["minimum", -BigInt(200_000), BigInt(0)], ["debit", BigInt(0), BigInt(1)]] as const) {
      const flow = await setup({ executionPolicy: d4aInvestmentPolicy, managed: true, nativeBalance: 3_000_000,
        avoidSponsoredFallback: true, quotedOutput: "287420" }, "1000000");
      const { fixture, storage, service, review, owner, walletToken } = flow;
      const buy = await flow.signReview(review);
      await fixture.land(buy.packet, buy.signed);
      fixture.advance(2_100);
      assert.equal((await service.reconcile(walletToken, taker, review.operationId)).status, "finalized");
      const purchase = (await storage.operation(owner, review.operationId)).reconciliation!;
      assert.equal(purchase.outputCreditAtoms, "286420");

      const sale = planningFixture({ executionPolicy: d4aInvestmentPolicy, sell: true, existing: true, managed: true,
        avoidSponsoredFallback: true, nativeBalance: 3_000_000, quotedOutput: "2000000" });
      sale.advance(2_100);
      sale.replaceManagedOrder();
      const exit = flow.build(storage, sale);
      const saleReview = await storage.saveReview(await exit.prepareReview(walletToken, taker, "sell", "286420"), `negative-sale-${kind}`);
      assert.equal((await exit.approve(walletToken, taker, saleReview.operationId, saleReview.commitment)).status, "prepared");
      const signed = await flow.signReview(saleReview, true, exit);
      await sale.land(signed.packet, signed.signed, variation, false, debit);
      let result;
      for (let i = 0; i < 3; i++) {
        sale.advance(1_000);
        result = await exit.reconcile(walletToken, taker, saleReview.operationId);
      }
      // The finalized mismatch never settles or releases the held reservation.
      assert.equal(result?.stage, "recovery-required");
      assert.equal((await storage.operation(owner, saleReview.operationId)).status, "pending");
      assert.equal(await storage.heldAtoms({ environment: "gecko-mainnet", network: "mainnet", account: output.ata,
        observedAt: fixture.now() }), "286420");
    }
  });

  await t.test("D4-A rejects an above-cap refreshed approval simulation before reserving", async () => {
    const flow = await setup({ executionPolicy: d4aInvestmentPolicy, sell: true, managed: true, existing: true,
      avoidSponsoredFallback: true, nativeBalance: 3_000_000, quotedOutput: "2000000" }, "286420");
    const { fixture, storage, review, walletToken } = flow;
    const reader = fixture.makeReader(storage.heldAtoms);
    // The review itself was within the cap; only the independently refreshed
    // pre-approval simulation returns 2,000,001 atoms.
    const refreshed = { ...reader, revalidateExecutionOrder: async () => ({ managed: true, simulation: {
      // The cap guard rejects before any seal verification, so only the
      // refreshed output is meaningful for this case.
      messageCommitment: "0".repeat(64),
      transactionCommitment: "0".repeat(64),
      balanceEffectCommitment: "0".repeat(64),
      cpiCommitment: "0".repeat(64),
      inputDebitAtoms: review.terms.inputAtoms,
      outputCreditAtoms: "2000001",
      minimumOutputAtoms: review.terms.minimumOutputAtoms,
      slot: "1",
      observedAt: fixture.now(),
      costs: { feeLamports: "0", rentLamports: "0",
        userPayableAdditionalLamports: "0", tradingRateBps: 0 },
    } }) };
    const guarded = createCanaryInvestment(fixture.config, refreshed, storage, fixture.rpc,
      async () => assert.fail("an above-cap approval cannot dispatch"), fixture.now);
    await assert.rejects(guarded.approve(walletToken, taker, review.operationId, review.commitment),
      /policy_sale_output_quoted/u);
    assert.equal((await sql`SELECT count(*)::int AS count FROM debro_transactions.intents`)[0].count, 0);
    assert.equal(await storage.heldAtoms({ environment: "gecko-mainnet", network: "mainnet", account: output.ata,
      observedAt: fixture.now() }), "0");
  });

  await t.test("D4-A restores an expired signing intent after reload with execution disabled", async () => {
    const flow = await setup({ managed: true, existing: true, avoidSponsoredFallback: true, nativeBalance: 3_000_000,
      longWindow: true, executionPolicy: d4aInvestmentPolicy }, "1000000");
    const { fixture, review, service, walletToken, storage } = flow;
    await service.approve(walletToken, taker, review.operationId, review.commitment);
    const signing = await Promise.allSettled([
      service.startSigning(walletToken, taker, review.operationId), service.startSigning(walletToken, taker, review.operationId),
    ]);
    assert.equal(signing.filter(result => result.status === "fulfilled").length, 1);
    assert.equal((await service.reconcile(walletToken, taker, review.operationId)).status, "signing");
    const before = (await sql`SELECT approval, canary_review_id FROM debro_transactions.intents WHERE id = ${review.operationId}`)[0];
    fixture.advance(30_000);
    await assert.rejects(service.startSigning(walletToken, taker, review.operationId), /canary-review-or-funds-expired/u);
    const restarted = await openCanaryStorage(sql, "fixture", fixture.now);
    const reader = fixture.makeReader(restarted.heldAtoms);
    const disabled = createCanaryInvestment({ ...fixture.config, capabilities: { ...fixture.config.capabilities,
      balances: false, orders: false, approval: false, reservations: false, signing: false, execution: false },
    }, reader, restarted, fixture.rpc, async () => assert.fail("recovery cannot dispatch"), fixture.now);
    assert.equal(disabled.canConfirm(), false);
    assert.equal(await restarted.unresolved(flow.owner), review.operationId);
    assert.equal(await restarted.unresolved({ ...flow.owner, userId: "another-owner" }), null);
    assert.equal((await disabled.reconcile(walletToken, taker, review.operationId)).expiredUnsubmitted, true);
    assert.equal(await restarted.unresolved(flow.owner), review.operationId);
    const after = (await sql`
      SELECT approval, canary_review_id, reservation, attempt_id, signature, submission_at_ms FROM debro_transactions.intents WHERE id = ${review.operationId}
    `)[0];
    assert.deepEqual(after, { ...before, reservation: "released", attempt_id: null, signature: null, submission_at_ms: null });
    assert.equal(await storage.heldAtoms({ environment: "gecko-mainnet", network: "mainnet", account: input.ata, observedAt: fixture.now() }), "0");
    fixture.replaceManagedOrder();
    const replacement = await storage.saveReview(await service.prepareReview(walletToken, taker, "buy", "1000000"), "replacement-purchase");
    assert.notEqual(replacement.messageCommitment, review.messageCommitment);
    assert.equal((await service.approve(walletToken, taker, replacement.operationId, replacement.commitment)).status, "prepared");
    assert.equal(await storage.unresolved(flow.owner), replacement.operationId);
    assert.equal(flow.dispatches(), 0);
  });

  await t.test("a lost executable review response replays the durable review without a provider request", async () => {
    const flow = await setup({ managed: true, existing: true, avoidSponsoredFallback: true, nativeBalance: 3_000_000,
      longWindow: true, executionPolicy: d4aInvestmentPolicy }, "1000000");
    const { fixture, order, review, service, storage, walletToken } = flow;
    const frozen = Date.now;
    Date.now = fixture.now;
    try {
      let saves = 0;
      const runtime = { config: fixture.config, reader: fixture.makeReader(storage.heldAtoms), investment: service, storage: {
        getReviewByRequest: storage.getReviewByRequest,
        async saveReview(...args: Parameters<typeof storage.saveReview>) {
          saves++;
          return storage.saveReview(...args);
        },
      } };
      const request = (key: string, inputAtoms = "1000000") => {
        const body = JSON.stringify({ assetId: "aaplx", direction: "buy", inputAtoms, wallet: taker, key });
        return handleCanaryReview(new Request("http://localhost/api/trading/canary-review", { method: "POST", body, headers: {
          "sec-fetch-site": "same-origin", "content-type": "application/json", "content-length": String(body.length),
        } }), walletToken, async () => runtime);
      };
      // The transport may drop a successful response after the durable write.
      const lost = await request("transport-recovery");
      assert.equal(lost.status, 200);
      await lost.body?.cancel();
      const calls = fixture.calls.length;
      const stored = await storage.getReviewByRequest(order.evidence, "transport-recovery");
      const replay = await (await request("transport-recovery")).json();
      assert.equal(replay.operationId, stored?.operationId);
      assert.equal(replay.messageCommitment, stored?.messageCommitment);
      assert.equal(replay.terms.inputAtoms, "1000000");
      assert.equal(saves, 1);
      assert.equal(fixture.calls.length, calls);
      assert.equal((await request("transport-recovery", "2000000")).status, 422);
      fixture.advance(30_000);
      const expired = await (await request("transport-recovery")).json();
      assert.equal(expired.recovery.newReviewKey, true);
      assert.equal(expired.operationId, undefined);
      assert.notEqual(review.operationId, replay.operationId);
      assert.equal(flow.dispatches(), 0);
    } finally {
      Date.now = frozen;
    }
  });

  await t.test("a claimed ambiguous D4-A submission retains its hold after the packet expires", async () => {
    const flow = await setup({ managed: true, existing: true, avoidSponsoredFallback: true, nativeBalance: 3_000_000,
      longWindow: true, executionPolicy: d4aInvestmentPolicy }, "1000000");
    const { fixture, review, storage, owner, service, walletToken } = flow;
    const { signed } = await flow.signReview(review);
    const claimed = await storage.operation(owner, review.operationId);
    assert.ok(claimed.attempt_id);
    fixture.advance(30_000);
    const restarted = await openCanaryStorage(sql, "fixture", fixture.now);
    assert.equal(await restarted.unresolved(owner), review.operationId);
    const result = await flow.build(restarted).reconcile(walletToken, taker, review.operationId);
    assert.equal(result.status, "pending");
    assert.equal(result.uncertain, true);
    assert.equal((await restarted.operation(owner, review.operationId)).attempt_id, claimed.attempt_id);
    assert.equal(await restarted.heldAtoms({ environment: "gecko-mainnet", network: "mainnet", account: input.ata,
      observedAt: fixture.now() }), "1000000");
    await assert.rejects(service.submit(walletToken, taker, review.operationId, signed));
    assert.equal(flow.dispatches(), 1);
  });

});
