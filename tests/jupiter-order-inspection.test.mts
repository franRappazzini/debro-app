import assert from "node:assert/strict";
import { createHash, createPrivateKey, createPublicKey, randomUUID, sign } from "node:crypto";
import { readFile } from "node:fs/promises";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import postgres from "postgres";
import { createJupiterCoordinator } from "../lib/transactions/jupiter-request-coordinator.mts";
import { postgresJupiterQuota } from "../lib/transactions/jupiter-postgres-quota.mts";
import { createJupiterOptionalGet } from "../lib/market-data/jupiter-optional-get.mts";
import { createManagedJupiterExecute } from "../lib/transactions/jupiter-adapter.mts";
import { createJupiterManagedTrading } from "../lib/transactions/jupiter-managed-trading.mts";
import { createCanaryInvestment } from "../lib/transactions/canary-investment.mts";
import { assertCanarySchema, openCanaryStorage } from "../lib/transactions/canary-storage.mts";
import { parseHistoryCursor } from "../lib/transactions/investment-history.mts";
import { investmentTerms } from "../lib/transactions/investment-execution-policy.mts";
import { canaryApprovedOperationLifetimeMs } from "../lib/transactions/intent.mts";
import { validatePlanningQuote } from "../lib/transactions/jupiter-contract.mts";
import { canonicalDigest, digest } from "../lib/transactions/reconciliation.mts";
import { investmentFailureKind, planInvestment } from "../lib/transactions/investment-plan.mts";
import { signApprovedPrivyTransaction } from "../lib/transactions/privy-signing.mts";
import { test } from "node:test";
import {
  address, createSolanaRpc, getAddressEncoder, getBase58Decoder, getCompiledTransactionMessageEncoder, getProgramDerivedAddress, type Slot,
} from "@solana/kit";
import { ASSOCIATED_TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import { createCanaryReader, investmentAsset } from "../lib/transactions/mainnet-canary.mts";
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

const canaryAsset = investmentAsset("aaplx")!;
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

function rfqPacket({ takerPaysRent = false, existing = false, feeBps = 119, inputAtoms = amountIn, outputAtoms = amountOut, idempotentAta = false }: { takerPaysRent?: boolean; existing?: boolean; feeBps?: number; inputAtoms?: string; outputAtoms?: string; idempotentAta?: boolean | "taker" } = {}) {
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
  if (existing && idempotentAta) {
    if (idempotentAta !== "taker") return packet(message);
    // Keep the idempotent create-ata but let the taker fund its rent: the gas
    // signer is removed, so its slot remaps onto the taker.
    const remap = (index: number) => index > 1 ? index - 1 : index;
    return packet({ ...message,
      header: { ...message.header, numSignerAccounts: 2 },
      staticAccounts: keys.filter(key => key !== gas),
      instructions: message.instructions.map(ix => ({ ...ix,
        programAddressIndex: remap(ix.programAddressIndex),
        accountIndices: ix.accountIndices?.map(remap) })),
    });
  }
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
  assert.equal(inspectOrderSigners(automaticWire, { ...order, router: "okx", maker: null,
    signaturePayer: gas, priorityPayer: gas }).sponsorship, "jupiter-automatic");
  const alternateSponsor = key(9);
  const alternateWire = await resolveV0Transaction(decodeV0Transaction(packet({ ...baseMessage,
    staticAccounts: [alternateSponsor, taker, compute], header: { ...baseMessage.header, numSignerAccounts: 2 },
  })));
  assert.equal(inspectOrderSigners(alternateWire, { ...order, router: "dflow", maker: null,
    signaturePayer: alternateSponsor, priorityPayer: alternateSponsor, rentPayer: alternateSponsor }).sponsorship, "jupiter-automatic");
  assert.throws(() => inspectOrderSigners(alternateWire, { ...order, router: "dflow", maker: null,
    signaturePayer: alternateSponsor, priorityPayer: alternateSponsor, rentPayer: gas }), /unsupported-additional-signer-or-rent-payer/u);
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
    assert.equal(url.searchParams.get("maxSupportedTransactionVersion"), null);
    assert.equal(url.searchParams.size, useTaker ? 4 : 3);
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

const otherAsset = investmentAsset("tslax")!;
const otherWallet = signerAddress(17);
const otherMint = { mint: address(otherAsset.mint), tokenProgram: tokenPrograms[1], decimals: otherAsset.decimals };
const otherAccounts = {
  taker: otherWallet, asset: otherAsset, seed: 17, userId: "did:privy:other",
  input: { ...input, ata: await takerTokenAddress(otherWallet, input) },
  output: { ...otherMint, ata: await takerTokenAddress(otherWallet, otherMint), makerAta: await takerTokenAddress(maker, otherMint) },
};
const defaultAccounts = { taker, asset: canaryAsset, seed: 2, userId: "did:privy:fixture", input, output };

function planningFixture({ accounts = defaultAccounts, spendable = "10000000", requestSuffix = "", nativeBalance = 0, sponsorship = "taker", def = "jupiterz", existing = false,
  idempotentAta = false, scaledMultiplier,
  badFunding = false, rejectFundingCpi = false, inconsistentNative = false, stale = false,
  alternativeSponsorship = false, reduceUnavailable = false, unknownInstruction = false,
  rejectFirst = false, missingFee = false, sell = false, unwrap = true,
  valuationOverride = {}, reducedOnlyMetis = false, metisSetup = false,
  metisSponsor = false, metisOutputReadonly = false, metisTransfer = false, metisSlippage = 100, reducedSponsored = false,
  managed = false, withheldMinimum = false, dangerousCpi = false, simulationMismatch = false, nativeExtras = false,
  returnedVersion = 0, managedRouter = "metis", unknownSigner = false, unsafeWritable = false,
  transient = [], transientSkip = 0, throttleSuggestion = false, requestCapacity = Infinity, localDeferral = false,
  split = false, sharedRoute = false, belowMinimum = false, longWindow = false, stressRequests = false, avoidSponsoredFallback = false, worseSponsoredFallback = false,
  quotedOutput = amountOut, fallbackOutput, simulatedCredit = 0,
  platformFeeBps, totalFeeBps, inputFee = false, largePool = false,
}: { accounts?: typeof defaultAccounts; spendable?: string; requestSuffix?: string; nativeBalance?: number; sponsorship?: "taker" | "jupiter"; def?: string; existing?: boolean; idempotentAta?: boolean | "taker"; scaledMultiplier?: string; badFunding?: boolean;
  rejectFundingCpi?: boolean; inconsistentNative?: boolean; stale?: boolean; alternativeSponsorship?: boolean;
  reduceUnavailable?: boolean; unknownInstruction?: boolean; rejectFirst?: boolean; missingFee?: boolean; sell?: boolean;
  unwrap?: boolean; valuationOverride?: Record<string, unknown>;
  reducedOnlyMetis?: boolean; metisSetup?: boolean; metisSponsor?: boolean; metisOutputReadonly?: boolean;
  metisTransfer?: boolean; metisSlippage?: number; reducedSponsored?: boolean;
  managed?: boolean; withheldMinimum?: boolean; dangerousCpi?: boolean; simulationMismatch?: boolean; nativeExtras?: boolean;
  returnedVersion?: number; managedRouter?: "metis" | "dflow" | "okx" | "future-router"; unknownSigner?: boolean; unsafeWritable?: boolean;
  transient?: ("no-route" | "quote-unavailable" | "quote-only" | "expired" | "balance" | "rfq-build" | "invalid-request" | "timeout" | "provider-failure")[];
  throttleSuggestion?: boolean; requestCapacity?: number; transientSkip?: number; localDeferral?: boolean;
  split?: boolean; sharedRoute?: boolean; belowMinimum?: boolean; longWindow?: boolean; stressRequests?: boolean; avoidSponsoredFallback?: boolean; worseSponsoredFallback?: boolean;
  quotedOutput?: string; fallbackOutput?: string; simulatedCredit?: number; platformFeeBps?: number; totalFeeBps?: number;
  inputFee?: boolean; largePool?: boolean } = {}) {
  const { token, snapshot } = fundedSimulationFixture();
  const rent = 1_559_560;
  const walletRent = 650_240;
  const rent165 = 1_488_440;
  const priority = 927;
  const { taker, input, output, asset, userId } = accounts;
  let activeNativeBalance = nativeBalance;
  let timestamp = now;
  let rejectPurchase = false;
  let sessionId = "fixture";
  let managedOrderRevision = 0;
  let currentOrder: { transaction: string; inputMint: string; outputMint: string; inAmount: string; outAmount: string;
    signatureFeeLamports: number; rentFeePayer: string | null; prioritizationFeeLamports?: number; router?: string };
  let transientCalls = 0;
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
  const poolState = key(22);
  const lookupKeys = managed ? [assetFrom.ata, assetTo.ata, assetFrom.makerAta, assetTo.makerAta,
    ...(platformFeeBps ? [platformFeeAccount] : []), ...(largePool ? [poolState] : [])] : [input.ata, output.ata];
  const mintAccount = (leg: Parameters<typeof tokenRpc>[0]) => ({
    executable: false, owner: leg.tokenProgram, data: {
      program: leg.tokenProgram === tokenPrograms[0] ? "spl-token" : "spl-token-2022", space: 82,
      parsed: { type: "mint", info: { isInitialized: true, decimals: leg.decimals, ...(leg.tokenProgram === tokenPrograms[1] ? {
        extensions: [{ extension: "transferHook", state: { programId: null } }, { extension: "pausableConfig", state: { paused: false } },
          ...(scaledMultiplier && leg.mint === asset.mint ? [{ extension: "scaledUiAmountConfig", state: {
            multiplier: scaledMultiplier, newMultiplier: scaledMultiplier, newMultiplierEffectiveTimestamp: "0" } }] : [])],
      } : {}) } },
    },
  });
  const clock = { owner: "Sysvar1111111111111111111111111111111111111", executable: false,
    data: { parsed: { type: "clock", info: { slot, unixTimestamp: now / 1000 } } } };
  const usdcBinary = token(input, taker, sell ? "1" : spendable);
  const xstockBinary = existing || sell ? token(output, taker, sell ? spendable : "1") : null;
  const takerBinary = nativeBalance ? snapshot(system, nativeBalance) : null;
  const parsed = new Map<string, unknown>([
    [input.ata, sell && !managed && !existing ? null : tokenRpc(input, taker, sell ? "1" : spendable)], [input.mint, mintAccount(input)],
    [output.ata, existing || sell ? tokenRpc(output, taker, sell ? spendable : "1") : null], [output.mint, mintAccount(output)],
    [input.makerAta, tokenRpc(input, unsafeWritable ? taker : maker, "20000000")], [output.makerAta, tokenRpc(output, maker, "5000000")],
    ...(platformFeeBps ? [[platformFeeAccount, tokenRpc(inputFee ? assetFrom : assetTo, maker, "0")] as const] : []),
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
    ...(platformFeeBps ? [[platformFeeAccount, token(inputFee ? assetFrom : assetTo, maker, "0")] as const] : []),
    [makerWrapped, makerNative(BigInt(6_000_000))], [tempWrapped, null],
    ...(largePool ? [[poolState, snapshot(liquidityProgram, 1_000_000, Buffer.alloc(1024))] as const] : []),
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
      const inputFeeAtoms = managedPacket && inputFee && platformFeeBps ? debit * BigInt(platformFeeBps) / BigInt(10_000) : BigInt(0);
      after.set(from.makerAta, token(from, maker, String(poolInput + debit - inputFeeAtoms)));
      if (inputFeeAtoms) after.set(platformFeeAccount, token(from, maker, String(inputFeeAtoms)));
      const innerInstructions = [];
      const transfer = (leg: typeof input | typeof output, source: string, destination: string, authority: string, amount: bigint) =>
        leg.tokenProgram === tokenPrograms[0] ? cpi(leg.tokenProgram, "transfer", { source, destination, authority, amount: String(amount) }) :
          cpi(leg.tokenProgram, "transferChecked", { source, destination, authority, mint: leg.mint,
            tokenAmount: { amount: String(amount), decimals: leg.decimals } });
      const fill = [transfer(from, from.ata, from.makerAta, taker, debit - inputFeeAtoms),
        ...(inputFeeAtoms ? [transfer(from, from.ata, platformFeeAccount, taker, inputFeeAtoms)] : [])];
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
        const platformFee = managedPacket && platformFeeBps && !inputFee ? receive * BigInt(platformFeeBps) / BigInt(10_000) : BigInt(0);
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
      innerInstructions.push({ index: managedPacket ? creations ? 1 : 0 : wire.instructions.findIndex(ix => ix.program === rfq), instructions: fill });
      const tokenBalances = (accounts: typeof before) => wire.accounts.flatMap(({ address: account }, accountIndex) => {
        const row = accounts.get(account);
        if (!row || !tokenPrograms.some(program => program === row.owner)) return [];
        const trade = account === platformFeeAccount ? inputFee ? assetFrom : assetTo : row.owner === tokenPrograms[1] ? output : account === makerWrapped ? fundingLeg : input;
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
    environment: "gecko-mainnet", network: "mainnet", tradingEnabled: true,
    appId: "fixture", appSecret: "synthetic", clientId: "fixture-client", rpcUrl: "https://rpc.example.invalid",
    databaseUrl: "postgresql://fixture.invalid", jupiterApiKey: "synthetic", coinGeckoApiKey: "synthetic",
  } as const;
  const orderGet: ReturnType<typeof createJupiterDiagnosticOrderGet> = async (request, withTaker, only, context) => {
      const funding = request.outputMint === wrapped.mint;
      const selectedSlippage = typeof only === "object" ? only.slippageBps : undefined;
      const excludes = typeof only === "object" ? only.excludeRouter : undefined;
      calls.push({ atoms: request.inputAtoms, only, taker: withTaker, funding });
      if (calls.length > requestCapacity) return { kind: "rate-limited", ...(localDeferral ? {} : { status: 429 }), retryAt: timestamp + 60_000 };
      if (context?.optional && throttleSuggestion && request.inputAtoms === "9000000") {
        return { kind: "rate-limited", status: 429, retryAt: timestamp + 50_000 };
      }
      if (withTaker && !funding && transient.length && transientCalls++ >= transientSkip) {
        const failure = transient.shift();
        if (failure === "no-route") return { kind: "response", status: 400, body: { error: "No routes found" } };
        if (failure === "quote-unavailable") return { kind: "response", status: 400, body: { error: "Failed to get quotes" } };
        if (failure === "timeout") return { kind: "timeout", retryAt: timestamp + 100 };
        if (failure === "provider-failure") return { kind: "provider-failure", status: 503 };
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
        data.writeUInt16LE(totalFeeBps ?? platformFeeBps ?? raw.feeBps, offset + 18);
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
            writableIndexes: [...(metisOutputReadonly ? [0, 2, 3] : [0, 1, 2, 3]), ...(platformFeeBps ? [4] : []), ...(largePool ? [platformFeeBps ? 5 : 4] : [])],
            readonlyIndexes: metisOutputReadonly ? [1] : [] }],
          instructions: [
            ...(!existing ? [{ programAddressIndex: ix(ASSOCIATED_TOKEN_PROGRAM_ADDRESS),
              accountIndices: [signers.indexOf(rentPayer!), outputIndex, takerIndex, ix(output.mint), ix(system), ix(address(output.tokenProgram))], data: Uint8Array.of(1) }] : []),
            { programAddressIndex: ix(aggregator), accountIndices: [...routeAccounts, sourceIndex + 2, sourceIndex + 3,
              ...(platformFeeBps ? [sourceIndex + 4] : []), ...(largePool ? [sourceIndex + (platformFeeBps ? 5 : 4)] : []), ix(liquidityProgram)], data },
          ],
        });
        const body = { ...raw, ...request, router: managedRouter, taker, maker: null, feeMint: request.inputMint, priceImpact: -0.1, slippageBps,
          inAmount: request.inputAtoms, requestId: `synthetic-managed-${sell ? "sell" : "buy"}-${managedOrderRevision}${requestSuffix}`, transaction, transactionVersion: returnedVersion,
          expireAt: null, lastValidBlockHeight: String(slot + BigInt(10)), gasless: metisSponsor,
          signatureFeePayer: feePayer, prioritizationFeePayer: null, prioritizationFeeLamports: 0,
          signatureFeeLamports: 5000 * signers.length, rentFeePayer: rentPayer, rentFeeLamports: rentPayer ? rent165 : 0,
          outAmount: quotedOutput, otherAmountThreshold: String(BigInt(quotedOutput) * BigInt(10_000 - slippageBps) / BigInt(10_000)), routePlan,
          ...(platformFeeBps === undefined ? {} : { feeBps: totalFeeBps ?? platformFeeBps, feeMint: inputFee ? assetFrom.mint : assetTo.mint,
            platformFee: { feeBps: platformFeeBps, feeMint: inputFee ? assetFrom.mint : assetTo.mint } }) };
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
        rfqPacket({ takerPaysRent, existing, idempotentAta, inputAtoms: request.inputAtoms, outputAtoms });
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
        signatureFeeLamports: signers * 5000, rentFeeLamports: funding || existing && !idempotentAta ? 0 : rent165,
        rentFeePayer: funding || existing && !idempotentAta ? null : idempotentAta === "taker" ? taker : takerPaysRent ? taker : gas,
      };
      currentOrder = response;
      orderPackets.set(response.transaction, response);
      return { kind: "response", body: { ...response, ...(missingFee ? { signatureFeeLamports: null } : {}),
        router: pinsJupiterz(only) || excludes === def || funding ? "jupiterz" : def }, status: 200 };
    };
  const makeReader = (held: Parameters<typeof createCanaryReader>[1]) => createCanaryReader(config, held, {
    rpc, now: () => timestamp,
    verify: async token => token === "fixture" || token === "fixture-token" || token === "synthetic-session"
      ? { userId, sessionId, expiresAt: (expiry + 120_000) / 1000 }
      : token === "other-user-same-wallet" ? { userId: "did:privy:shared", sessionId, expiresAt: (expiry + 120_000) / 1000 }
      : null,
    associated: async id => new Map(id === userId || id === "did:privy:shared" ? [[taker, "embedded" as const]] : []),
    orderGet: wallet => { assert.equal(wallet, taker); return orderGet; },
  });
  const reader = makeReader(async () => "0");
  return { userId, calls, simulations, config, rpc, makeReader, rejectPurchase: (reject: boolean) => { rejectPurchase = reject; }, now: () => timestamp, advance: (ms: number) => { timestamp += ms; },
    setNativeBalance: (lamports: number) => { binary.set(taker, snapshot(system, lamports)); },
    setSpendable: (atoms: string) => {
      const leg = sell ? output : input;
      parsed.set(leg.ata, tokenRpc(leg, taker, atoms));
      binary.set(leg.ata, token(leg, taker, atoms));
    },
    setSimulationVariation: (variation: bigint) => { simulationVariation = variation; },
    changeSession: () => { sessionId = "different-fixture-session"; },
    replaceManagedOrder: () => { managedOrderRevision++; },
    planTicket: (atoms: string) => reader.planTicket("fixture-token", taker, asset, sell ? "sell" : "buy", atoms),
    run: async (atoms = spendable) => planInvestment({
      balance: await reader.balance("fixture-token", taker, asset), asset, rpc, orderGet, now: () => timestamp,
      direction: sell ? "sell" : "buy", inputAtoms: atoms,
      policy: investmentTerms,
    }),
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
    .prepareExecutionOrder("fixture-token", taker, canaryAsset, "buy", "10000000");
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
  assert.deepEqual(fixture.calls.map(call => call.only), [undefined, { excludeRouter: "metis" }]);
  assert.ok(fixture.calls.every(call => call.taker));
  assert.equal(plan.attempts[0].result, "rejected");
  assert.equal(plan.terms.valuationSource, null);
  assert.equal(plan.terms.userNativeCostUsdcAtoms, null);
  assert.deepEqual(plan.terms.additionalNetworkCostUsdcAtoms, { numerator: "0", denominator: "1" });
  assert.ok(plan.expiresAt > now);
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
    assert.ok(plan.attempts.every(attempt => attempt.stage !== "valuation"));
  }
});

test("Metis observations can check ALT privileges, setup and signer metadata without treating the route as safe", async () => {
  for (const [settings, diagnostic] of [
    [{ existing: true }, "unverified-managed-entrypoint"],
    [{ metisSetup: true, metisSponsor: true }, "unverified-managed-entrypoint"],
    [{ metisOutputReadonly: true }, "unverified-managed-entrypoint"],
    [{ metisTransfer: true }, "unverified-managed-entrypoint"],
    [{ metisSlippage: 101 }, "unverified-managed-entrypoint"],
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

test("automatic slippage accepts Jupiter recommendations without an override", async () => {
  const fixture = planningFixture({ managed: true, avoidSponsoredFallback: true, nativeBalance: 3_000_000, metisSlippage: 522 });
  const plan = await fixture.run();
  assert.equal(plan.kind, "direct-user-funded", JSON.stringify(plan));
  assert.equal(plan.investment.returnedSlippageBps, 522);
  assert.ok(fixture.calls.every(call => call.only === undefined || typeof call.only !== "object" || !("slippageBps" in call.only)));
});

test("request-scoped authorization remains bound to its selected wallet", async () => {
  const fixture = planningFixture({});
  const reader = fixture.makeReader(async () => "0");
  const identity = await reader.authorize("fixture", taker);
  await assert.rejects(reader.balance("fixture", taker, canaryAsset, undefined,
    { ...identity, selectedWallet: otherWallet }), /session_expired/u);
});

test("a verified user-funded route does not trigger a comparison or valuation", async () => {
  const fixture = planningFixture({ nativeBalance: 3_000_000 });
  const plan = await fixture.run();
  assert.equal(plan.kind, "direct-user-funded", JSON.stringify(plan));
  assert.equal(plan.investment.minimumOutputAtoms, amountOut);
  assert.deepEqual(fixture.calls.map(call => call.only), [undefined]);
  assert.deepEqual(fixture.simulations, ["investment"]);
  assert.equal(plan.terms.userNativeCostUsdcAtoms, null);
});

test("ticket endpoint keeps successful presentation routing-free and exposes failed attempt history", async () => {
  const send = async (planner: ReturnType<typeof planningFixture>, userId: string) => {
    const runtime = {
      config: { capabilities: { orders: true, balances: true } },
      reader: {
        async authorize(_token: string, selectedWallet: string) { return { userId, sessionId: "ticket-session", expiresAt: Number.MAX_SAFE_INTEGER, selectedWallet, walletKind: null }; },
        planTicket(_token: string, _wallet: string, _asset: typeof canaryAsset, _direction: "buy" | "sell", atoms: string) {
          return planner.planTicket(atoms);
        },
        async planInvestment() { assert.fail("ticket requests cannot plan an investment"); },
      },
    };
    const body = JSON.stringify({ wallet: taker, assetId: "aaplx", inputAtoms: "2700000", direction: "sell" });
    return handleCanaryPlan(new Request("https://preview.example/api/trading/canary-plan", {
      method: "POST", headers: { origin: "https://preview.example", "sec-fetch-site": "same-origin",
        "content-type": "application/json", "content-length": String(body.length) }, body,
    }), "ticket-token", async () => runtime, () => now);
  };
  const success = await send(planningFixture({ sell: true, existing: true,
    managed: true, avoidSponsoredFallback: true, nativeBalance: 3_000_000, quotedOutput: "2000001",
    fallbackOutput: "1999000" }), "ticket-success-owner");
  assert.equal(success.status, 200);
  const presentation = await success.json();
  assert.ok(presentation.terms);
  // The Owner-facing ticket stays presentation-only on success.
  assert.equal(presentation.attempts, undefined);
  assert.doesNotMatch(JSON.stringify(presentation), /router|attempts/u);
  const failure = await send(planningFixture({ sell: true, existing: true,
    managed: true, avoidSponsoredFallback: true, nativeBalance: 3_000_000, quotedOutput: "2000001",
    transient: ["no-route"], requestCapacity: 1 }), "ticket-failure-owner");
  const refused = await failure.json();
  assert.ok(refused.reason);
  assert.ok(refused.attempts.some((attempt: { diagnostic?: { code: string } }) =>
    attempt.diagnostic?.code === "jupiter_rate_limited"), JSON.stringify(refused.attempts));
});

test("fails closed on insufficient native funds, unsupported routers, inconsistent evidence and stale responses", async () => {
  for (const [settings, reason] of [
    [{}, "native-funds-required"],
    [{ inconsistentNative: true }, "no-supported-route"],
    [{ missingFee: true }, "no-supported-route"],
    [{ unknownInstruction: true }, "no-supported-route"],
    [{ stale: true }, "stale-evidence"],
    [{ def: "rate-limit" }, "rate-limited"],
    [{ sell: true }, "native-funds-required"],
  ] as const) {
    const fixture = planningFixture(settings);
    const plan = await fixture.run();
    assert.equal(plan.kind, "unavailable", JSON.stringify({ settings, plan }));
    assert.equal(plan.reason, reason, JSON.stringify({ settings, plan }));
    assert.doesNotMatch(JSON.stringify(plan), /private raw provider failure/u);
    if ("def" in settings) assert.equal(fixture.calls.length, 1);
    assert.ok(fixture.calls.every(call => !call.funding));
  }
  for (const def of ["dflow", "okx"]) {
    const plan = await planningFixture({ def, sponsorship: "jupiter" }).run();
    assert.equal(plan.kind, "direct-sponsored", JSON.stringify(plan));
    assert.equal(plan.attempts[0].result, "rejected");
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

test("ticket does not request optional valuation or sponsorship", async () => {
  const fixture = planningFixture({ nativeBalance: 3_000_000, alternativeSponsorship: true, throttleSuggestion: true });
  const result = await fixture.planTicket("4500000");
  assert.ok(result.terms);
  assert.equal(result.terms.costs.additional, null);
  assert.equal(result.terms.costs.additionalSol, "0.00155956");
  assert.equal(result.terms.costs.alternative, null);
  assert.ok(fixture.calls.every(call => call.taker && call.atoms === "4500000"));
});

test("normal ticket exhausts no-route recovery and stops on a permanent balance rejection", async () => {
  const routes = planningFixture({ existing: true, transient: ["no-route", "no-route", "no-route"] });
  const missing = await routes.planTicket("5000000");
  assert.equal(missing.reason, "no-supported-route");
  assert.equal(missing.failure, "no-provider-route");
  assert.ok(Array.isArray(missing.attempts) && missing.attempts.length > 0);
  assert.ok(missing.attempts.every(attempt => typeof attempt.stage === "string"));
  assert.equal(routes.calls.length, 3);
  const balance = planningFixture({ existing: true, transient: ["no-route", "balance"] });
  const result = await balance.planTicket("5000000");
  assert.equal(result.reason, "insufficient-balance");
  assert.equal(result.retryAfterMs, undefined);
  assert.equal(balance.calls.length, 2);
});

test("transient quote aggregation failures retry provider-first and recover", async () => {
  const fixture = planningFixture({ existing: true, transient: ["quote-unavailable", "quote-unavailable"] });
  const plan = await fixture.run();
  assert.equal(plan.kind, "direct-sponsored", JSON.stringify(plan));
  assert.deepEqual(fixture.calls.map(call => call.only), [undefined, undefined, undefined]);
  assert.equal(plan.attempts.length, 3);
  assert.equal(plan.attempts[0].diagnostic?.code, "jupiter_quote_unavailable");
  assert.equal(plan.attempts[2].result, "verified");
});

test("an exhausted provider quote failure stays distinct from a definitive no-route", async () => {
  const fixture = planningFixture({ existing: true, transient: ["quote-unavailable", "quote-unavailable", "quote-unavailable"] });
  const plan = await fixture.run();
  assert.equal(plan.kind, "unavailable");
  if (plan.kind !== "unavailable") return;
  assert.equal(plan.reason, "provider-temporary");
  assert.equal(plan.failure, "provider-failure");
  assert.ok(plan.retryAt !== undefined);
  assert.equal(fixture.calls.length, 3);
  const definitive = planningFixture({ existing: true, transient: ["no-route", "no-route", "no-route"] });
  const absent = await definitive.run();
  assert.equal(absent.kind, "unavailable");
  if (absent.kind !== "unavailable") return;
  assert.equal(absent.reason, "no-supported-route");
  assert.equal(absent.failure, "no-provider-route");
});

test("a rejected router is re-offered once after its fallback has no route", async () => {
  const fixture = planningFixture({ existing: true, transient: ["rfq-build", "no-route"] });
  const plan = await fixture.run();
  assert.equal(plan.kind, "direct-sponsored", JSON.stringify(plan));
  assert.deepEqual(fixture.calls.map(call => call.only), [undefined, { excludeRouter: "jupiterz" }, undefined]);
  assert.deepEqual(plan.attempts.map(attempt => attempt.diagnostic?.code ?? attempt.result),
    ["jupiter_route_build_unavailable", "jupiter_no_route", "verified"]);
});

test("a duplicate unrestricted re-offer keeps the earlier route-specific rejection", async () => {
  const fixture = planningFixture({ managed: true, managedRouter: "dflow", nativeBalance: 3_000_000,
    transient: ["no-route"], transientSkip: 1 });
  const plan = await fixture.run();
  assert.equal(plan.kind, "unavailable");
  if (plan.kind !== "unavailable") return;
  assert.equal(plan.reason, "no-supported-route");
  assert.equal(plan.failure, "simulation-failure");
  assert.deepEqual(fixture.calls.map(call => call.only), [undefined, { excludeRouter: "dflow" }, undefined]);
  assert.equal(plan.attempts.length, 2);
  assert.equal(plan.attempts.at(-1)?.diagnostic?.code, "jupiter_no_route");
  const review = planningFixture({ managed: true, managedRouter: "dflow", nativeBalance: 3_000_000,
    transient: ["no-route"], transientSkip: 1 });
  await assert.rejects(review.makeReader(async () => "0")
    .prepareExecutionOrder("fixture", taker, canaryAsset, "buy", "10000000"),
  { message: "simulation_evidence" });
});

test("initial discovery leaves every Jupiter router eligible for buy and sell", async () => {
  for (const sell of [false, true]) {
    const fixture = planningFixture({ sell, existing: true, nativeBalance: 3_000_000 });
    await fixture.run(sell ? "1000000" : "10000000");
    assert.ok(fixture.calls.length > 0);
    assert.equal(fixture.calls[0].only, undefined, JSON.stringify({ sell, calls: fixture.calls }));
    assert.equal(fixture.calls[0].taker, true);
    assert.ok(fixture.calls.every(call => call.only === undefined ||
      typeof call.only !== "object" || call.only.excludeRouters === undefined));
  }
});

test("an existing output account with a sponsored idempotent create-ata and conservative rent still verifies", async () => {
  const fixture = planningFixture({ existing: true, idempotentAta: true, sponsorship: "jupiter" });
  const plan = await fixture.run();
  assert.equal(plan.kind, "direct-sponsored", JSON.stringify(plan));
  assert.equal(plan.investment.costs.setup.lamports, "0");
  assert.equal(plan.investment.costs.setup.payer, null);
  assert.equal(plan.investment.costs.reportedSetupLamports, "1488440");
  assert.deepEqual(fixture.simulations, ["investment"]);
  // A taker-funded idempotent creation could recreate a closed account and
  // charge rent the review never authorized, so it stays rejected.
  const takerFunded = planningFixture({ existing: true, idempotentAta: "taker" });
  const rejected = await takerFunded.run();
  assert.equal(rejected.attempts[0].diagnostic?.profileReason, "profile-taker-rent-payer");
});

test("a transient unrestricted re-offer is not reported as a definitive no-route", async () => {
  const fixture = planningFixture({ existing: true,
    transient: ["rfq-build", "no-route", "quote-unavailable", "quote-unavailable", "quote-unavailable"] });
  const plan = await fixture.run();
  assert.equal(plan.kind, "unavailable");
  if (plan.kind !== "unavailable") return;
  assert.equal(plan.reason, "provider-temporary");
  assert.equal(plan.failure, "provider-failure");
  assert.equal(fixture.calls.length, 5);
  assert.deepEqual(plan.attempts.map(attempt => attempt.diagnostic?.code),
    ["jupiter_route_build_unavailable", "jupiter_no_route", "jupiter_quote_unavailable",
      "jupiter_quote_unavailable", "jupiter_quote_unavailable"]);
  const earlier = planningFixture({ existing: true,
    transient: ["no-route", "quote-unavailable", "quote-unavailable"] });
  const transient = await earlier.run();
  assert.equal(transient.kind, "unavailable");
  if (transient.kind !== "unavailable") return;
  assert.equal(transient.reason, "provider-temporary");
  assert.equal(transient.failure, "provider-failure");
  const ticket = planningFixture({ existing: true,
    transient: ["no-route", "quote-unavailable", "quote-unavailable"] });
  const result = await ticket.planTicket("5000000");
  assert.equal(result.reason, "provider-temporary");
  assert.equal(result.failure, "provider-failure");
  assert.equal(result.diagnostic?.code, "jupiter_quote_unavailable");
  const review = planningFixture({ existing: true,
    transient: ["no-route", "quote-unavailable", "quote-unavailable"] });
  await assert.rejects(review.makeReader(async () => "0")
    .prepareExecutionOrder("fixture", taker, canaryAsset, "buy", "1000000"),
  { message: "jupiter_quote_unavailable" });
  for (const [failure, code] of [["timeout", "jupiter_timeout"], ["provider-failure", "jupiter_provider_failure"]] as const) {
    const transport = planningFixture({ existing: true, transient: ["no-route", failure] });
    const outcome = await transport.run();
    assert.equal(outcome.kind, "unavailable");
    if (outcome.kind !== "unavailable") return;
    assert.equal(outcome.reason, "provider-temporary");
    assert.equal(outcome.failure, "provider-failure");
    const ticketFailure = planningFixture({ existing: true, transient: ["no-route", failure] });
    const ticketOutcome = await ticketFailure.planTicket("5000000");
    assert.equal(ticketOutcome.reason, "provider-temporary");
    assert.equal(ticketOutcome.diagnostic?.code, code);
  }
});

test("a scaled xStock mint like CRWDx keeps its JupiterZ route and exact scale", async () => {
  const fixture = planningFixture({ existing: true, nativeBalance: 3_000_000, scaledMultiplier: "4" });
  const plan = await fixture.run();
  assert.equal(plan.kind, "direct-sponsored", JSON.stringify(plan));
  const scale = plan.terms.quantityScale;
  assert.equal(BigInt(scale.numerator) * BigInt(100_000_000), BigInt(scale.denominator) * BigInt(4));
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
    ["jupiter_no_route", "no-provider-route"], ["jupiter_quote_unavailable", "provider-failure"], ["jupiter_malformed_response", "unsupported-format"],
    ["jupiter_missing_transaction", "unsupported-format"], ["jupiter_router_mismatch", "unsupported-format"],
    ["jupiter_wallet_requirement", "unsupported-format"], ["provider_expiry_missing", "unsupported-format"],
    ["mint_scale_changed", "unsupported-format"], ["balance_accounts", "simulation-failure"],
    ["simulation_profile", "simulation-failure"],
    ["policy_slippage", "slippage-restriction"], ["policy_minimum_output", "slippage-restriction"],
    ["jupiter_rate_limited", "rate-limit"], ["jupiter_timeout", "timeout"],
  ] as const) assert.equal(investmentFailureKind(code), expected, code);
  assert.equal(investmentFailureKind("simulation_rpc_error", undefined, {
    code: "simulation_rpc_error", metadata: { insufficientLamports: 1 } }), "insufficient-network-funds");
  assert.equal(investmentFailureKind("simulation_rpc_error"), "simulation-failure");
  assert.equal(investmentFailureKind(undefined, "native-funds-required"), "insufficient-network-funds");
});

test("custom slippage is passed exactly and never silently widened", async () => {
  const fixture = planningFixture({ managed: true, existing: true, nativeBalance: 3_000_000 });
  const reader = fixture.makeReader(async () => "0");
  const review = await reader.planTicket("fixture-token", taker, canaryAsset, "buy", "1000000", undefined, { mode: "custom", bps: 250 });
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
  { maximumSlippageBps: 50 }, 50), /policy_slippage/u);
});

test("custom slippage stays the selected mode on a JupiterZ-only fallback request", async () => {
  const fixture = planningFixture({ existing: true, nativeBalance: 3_000_000, def: "jupiterz", managed: false,
    avoidSponsoredFallback: true });
  const reader = fixture.makeReader(async () => "0");
  const order = await reader.prepareExecutionOrder("fixture", taker, canaryAsset, "buy", "10000000", undefined,
    { mode: "custom", bps: 250 });
  assert.ok(fixture.calls.length > 0);
  assert.ok(fixture.calls.every(call => typeof call.only === "object" && call.only?.slippageBps === 250),
    JSON.stringify(fixture.calls.map(call => call.only)));
  assert.equal(order.execution.presentation.requestedSlippageBps, 250);
  assert.equal(order.execution.presentation.returnedSlippageBps, 0);
});

test("general managed ExactIn sales are supported when the canary fixed-output policy is not applied", async () => {
  const fixture = planningFixture({ sell: true, managed: true, existing: true, nativeBalance: 3_000_000,
    quotedOutput: "1900000" });
  const plan = await fixture.run("2700000");
  // The managed ExactIn sale is inspected and simulated rather than rejected
  // before inspection as a non-JupiterZ simulation profile.
  assert.ok(plan.attempts.some(attempt => attempt.router === "metis" && attempt.result === "verified"), JSON.stringify(plan.attempts));
  assert.ok(fixture.simulations.includes("investment"));
  assert.ok(plan.attempts.every(attempt => attempt.diagnostic?.code !== "simulation_profile"));
});

test("managed ExactIn verifies an input-mint fee within the authorized debit", async () => {
  for (const sell of [false, true]) {
    const fixture = planningFixture({ sell, managed: true, existing: true, nativeBalance: 3_000_000,
      quotedOutput: "1900000", platformFeeBps: 10, inputFee: true, sharedRoute: true, avoidSponsoredFallback: true });
    const plan = await fixture.run("1000000");
    assert.equal(plan.kind, "direct-user-funded", JSON.stringify(plan));
    assert.equal(plan.investment.inputAtoms, "1000000");
    assert.equal(plan.investment.costs.tradingFee.feeMint, plan.investment.inputMint);
    assert.equal(plan.investment.verification, "simulated");
    const unsafe = planningFixture({ sell, managed: true, existing: true, nativeBalance: 3_000_000,
      quotedOutput: "1900000", platformFeeBps: 10, inputFee: true, sharedRoute: true,
      avoidSponsoredFallback: true, dangerousCpi: true });
    const rejected = await unsafe.run("1000000");
    assert.ok(rejected.attempts.every(attempt => attempt.result !== "verified"));
  }
});

test("gasless managed ExactIn keeps total input fee separate from platform fee through review", async () => {
  const fixture = planningFixture({ managed: true, metisSponsor: true, existing: true, totalFeeBps: 460,
    platformFeeBps: 10, inputFee: true, sharedRoute: true, quotedOutput: "278215", avoidSponsoredFallback: true });
  const plan = await fixture.run("1000000");
  assert.equal(plan.kind, "direct-sponsored", JSON.stringify(plan));
  assert.equal(plan.investment.inputAtoms, "1000000");
  assert.equal(plan.investment.minimumOutputAtoms, "275432");
  assert.equal(plan.investment.costs.tradingFee.rateBps, 460);
  assert.equal(plan.investment.costs.tradingFee.platformRateBps, 10);
  assert.equal(plan.investment.costs.tradingFee.platformAtoms, null);
  assert.equal(plan.investment.costs.upfrontLamports, "0");
  assert.equal(plan.investment.costs.signature.payer, "jupiter");
  assert.equal(plan.investment.costs.tradingFee.feeMint, plan.investment.inputMint);
  assert.equal(plan.investment.verification, "simulated");
  assert.deepEqual(fixture.simulations, ["investment"]);
});

test("a managed sale discovers its fee destination from the simulation", async () => {
  const fixture = planningFixture({ sell: true, managed: true, existing: true, nativeBalance: 3_000_000,
    quotedOutput: "1900000", platformFeeBps: 10, sharedRoute: true });
  const plan = await fixture.run("2700000");
  assert.ok(plan.attempts.some(attempt => attempt.router === "metis" && attempt.result === "verified"),
    JSON.stringify(plan.attempts));
});

test("managed buy and sell ignore unrelated large pool state while checking the fee account", async () => {
  for (const sell of [false, true]) {
    const fixture = planningFixture({ sell, managed: true, existing: true, nativeBalance: 3_000_000,
      quotedOutput: "1900000", platformFeeBps: 10, sharedRoute: true, largePool: true });
    const plan = await fixture.run("1000000");
    assert.ok(plan.attempts.some(attempt => attempt.router === "metis" && attempt.result === "verified"),
      JSON.stringify(plan.attempts));
  }
});

test("executable orders recover from route-specific HTTP 400s", async () => {
  for (const failure of ["no-route", "rfq-build"] as const) {
    const fixture = planningFixture({ existing: true, managed: true, nativeBalance: 3_000_000,
      avoidSponsoredFallback: true, transient: [failure] });
    const order = await fixture.makeReader(async () => "0").prepareExecutionOrder("fixture", taker, canaryAsset, "buy", "1000000");
    assert.equal(order.inputAtoms, "1000000");
    assert.equal(order.policy, investmentTerms.version);
    assert.equal(order.execution.leg.kind, "direct");
    const orders = fixture.calls.filter(call => call.taker);
    assert.deepEqual(orders.slice(0, 2), [undefined, failure === "rfq-build" ? { excludeRouter: "jupiterz" } : undefined]
      .map(only => ({ atoms: "1000000", only, taker: true, funding: false })));
    assert.ok(orders.length <= 3 && orders.every(order => order.atoms === "1000000" && !order.funding));
  }

  // The earlier route-specific no-route stays primary over the later generic
  // HTTP rejection; a permanent balance response still supersedes it.
  for (const [failure, code] of [["invalid-request", "jupiter_no_route"], ["balance", "insufficient_balance"]] as const) {
    const fixture = planningFixture({ existing: true, transient: ["no-route", failure] });
    await assert.rejects(fixture.makeReader(async () => "0").prepareExecutionOrder("fixture", taker, canaryAsset, "buy", "1000000"),
      { message: code, retryAt: undefined });
    assert.equal(fixture.calls.length, 2);
  }
  const limited = planningFixture({ existing: true, transient: ["no-route"], requestCapacity: 1 });
  await assert.rejects(limited.makeReader(async () => "0").prepareExecutionOrder("fixture", taker, canaryAsset, "buy", "1000000"),
    { message: "jupiter_rate_limited", retryAt: limited.now() + 60_000 });
  assert.equal(limited.calls.length, 2);
  const local = planningFixture({ existing: true, transient: ["rfq-build"], requestCapacity: 1, localDeferral: true });
  await assert.rejects(local.makeReader(async () => "0").prepareExecutionOrder("fixture", taker, canaryAsset, "buy", "1000000"), error => {
    assert.ok(error instanceof CanaryReviewFailure);
    assert.equal(error.diagnostic.code, "jupiter_route_build_unavailable");
    assert.equal(error.attempts?.[0]?.router, "jupiterz");
    assert.equal(error.attempts?.at(-1)?.diagnostic?.code, "jupiter_local_admission");
    return true;
  });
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

test("managed execute accepts a response after five seconds without redispatching", { timeout: 10_000 }, async () => {
  let calls = 0;
  const exchange = createManagedJupiterExecute("offline-key", async (_url, init) => {
    calls++;
    await new Promise(resolve => setTimeout(resolve, 5_100));
    assert.equal(init?.signal?.aborted, false);
    return Response.json({ status: "Success", code: 0, signature: getBase58Decoder().decode(new Uint8Array(64).fill(4)),
      slot: "303", totalInputAmount: "100", totalOutputAmount: "98" });
  });
  const result = await exchange({ signedTransaction: rfqPacket(), requestId: "offline-order", lastValidBlockHeight: "404",
    inputAtoms: "100", outputAtoms: "99", minimumOutputAtoms: "97" });
  assert.equal(result.kind, "reported-success");
  assert.equal(calls, 1);
});

test("managed Jupiter service runs the real migration through review, signing, submission and result persistence", {
  skip: !process.env.DEBRO_TEST_POSTGRES_SOCKET,
}, async t => {
  const host = process.env.DEBRO_TEST_POSTGRES_SOCKET!;
  const admin = postgres({ host, port: 5432, database: "postgres", user: "debro_fixture", password: "", ssl: false, onnotice() {} });
  await admin`DROP DATABASE IF EXISTS debro_managed_fixture WITH (FORCE)`;
  await admin`CREATE DATABASE debro_managed_fixture`;
  await admin.end();
  const sql = postgres({ host, port: 5432, database: "debro_managed_fixture", user: "debro_fixture", password: "",
    ssl: false, max: 4, onnotice() {} });
  t.after(() => sql.end());
  const migration = await sql.reserve();
  try {
    // The actual deployment migrations, with no test-only ALTER TABLE.
    for (const name of ["0001_transaction_journal", "0011_jupiter_managed_orders"]) {
      await migration.unsafe(await readFile(new URL(`../db/migrations/${name}.sql`, import.meta.url), "utf8"));
    }
  } finally {
    migration.release();
  }
  const [column] = await sql`SELECT 1 AS present FROM pg_attribute
    WHERE attrelid = to_regclass('debro_transactions.jupiter_managed_orders')
      AND attname = 'message_commitment' AND NOT attisdropped`;
  assert.ok(column, "message_commitment must come from migration 0011");

  const at = now;
  const wallet = taker;
  const owner = "managed-owner";
  let session = "managed-session-a";
  const identity = (selectedWallet: string) => ({ userId: owner, sessionId: session, selectedWallet, walletKind: "embedded" as const,
    expiresAt: Math.floor(at / 1000) + 3600 });
  const mint = { cluster: "mainnet" as const, mint: canaryAsset.mint, decimals: canaryAsset.decimals,
    tokenProgram: canaryAsset.tokenProgram,
    clock: { unixTimestamp: BigInt(Math.floor(at / 1000)), slot: BigInt(200), observedAt: at, validUntil: at + 60_000 },
    multiplier: 1, scaled: false, validUntil: at + 60_000 };
  const usdcMint = { ...mint, mint: walletNetworks.mainnet.usdcMint, decimals: 6,
    tokenProgram: walletNetworks.mainnet.usdcProgram };
  const reader = {
    authorize: async (_token: string, selected: string) => identity(selected),
    balance: async () => ({ environment: "gecko-mainnet", network: "mainnet", userId: owner, sessionId: session,
      wallet, observedAt: at - 100, expiresAt: at + 60_000, slot: "200",
      usdc: { account: key(31), atoms: "10000000", availableAtoms: "10000000", mint: usdcMint },
      xstock: { account: key(32), atoms: "0", availableAtoms: "0", mint } }),
  } as unknown as Parameters<typeof createJupiterManagedTrading>[0]["reader"];

  let providerSequence = 0;
  let executeCalls = 0;
  let statusLookups = 0;
  const requestIds: string[] = [];
  const trading = createJupiterManagedTrading({
    rpc: {} as ReturnType<typeof createSolanaRpc>,
    config: { environment: "gecko-mainnet", network: "mainnet", tradingEnabled: true, jupiterApiKey: "fixture" },
    reader, sql,
    orderGet: selected => {
      assert.equal(selected, wallet);
      return (async () => {
        const requestId = `managed-request-${++providerSequence}`;
        requestIds.push(requestId);
        return { kind: "response" as const, status: 200, body: {
          router: "metis", inputMint: walletNetworks.mainnet.usdcMint, outputMint: canaryAsset.mint,
          inAmount: "10000000", outAmount: "2800000", otherAmountThreshold: "2772000", taker: wallet,
          swapMode: "ExactIn", transaction: packet(baseMessage), requestId,
          priceImpact: 0, slippageBps: 50, lastValidBlockHeight: "500",
        } };
      }) as unknown as ReturnType<typeof createJupiterDiagnosticOrderGet>;
    },
    execute: async input => {
      executeCalls++;
      assert.equal(input.requestId, requestIds.at(-1));
      if (executeCalls === 1) {
        return { kind: "reported-success", signature: getBase58Decoder().decode(new Uint8Array(64).fill(4)),
          slot: "500", inputAtoms: input.inputAtoms, outputAtoms: "2790000" };
      }
      return { kind: "ambiguous", reason: "timeout", signature: getBase58Decoder().decode(new Uint8Array(64).fill(5)) };
    },
    statusLookup: async signature => {
      statusLookups++;
      assert.equal(signature, getBase58Decoder().decode(new Uint8Array(64).fill(5)));
      // RPC status proves landing and slot, not token amounts.
      return { kind: "reported-success", signature, slot: "600" };
    },
    now: () => at,
  });

  const prepare = (key: string) => trading.prepareReview("fixture-token", wallet, canaryAsset, "buy", "10000000", key);
  const signOrder = async (operationId: string, commitment: string) => {
    const signing = await trading.startSigning("fixture-token", wallet, operationId, commitment);
    const parsed = decodeV0Transaction(signing.transaction);
    const bytes = Uint8Array.from(Buffer.from(signing.transaction, "base64"));
    const index = parsed.signers.indexOf(wallet);
    assert.ok(index >= 0);
    bytes.set(sign(null, parsed.messageBytes, fixtureKey(2)), 1 + 64 * index);
    return { signing, signed: Buffer.from(bytes).toString("base64") };
  };

  // 1. Review -> signing -> submission -> provider result persistence.
  const first = await prepare("managed-key-1");
  assert.equal(first.managed, true);
  assert.equal("messageCommitment" in first, false, "review does not fabricate a signing commitment");
  assert.equal((await prepare("managed-key-1")).operationId, first.operationId);
  const firstSigned = await signOrder(first.operationId, first.commitment);
  assert.match(firstSigned.signing.messageCommitment, /^[a-f0-9]{64}$/u);
  // A changed message is rejected with its precise diagnostic, not a generic failure.
  const firstParsed = decodeV0Transaction(firstSigned.signing.transaction);
  const firstMessageOffset = 1 + firstParsed.slots.length * 64;
  const changedMessage = encoder.encode({ ...firstParsed.message, lifetimeToken: key(90) });
  const tampered = Buffer.concat([Buffer.from(firstSigned.signed, "base64").subarray(0, firstMessageOffset),
    Buffer.from(changedMessage)]).toString("base64");
  await assert.rejects(trading.submit("fixture-token", wallet, first.operationId, first.commitment, tampered),
    error => error instanceof Error && /different transaction message/u.test(error.message) &&
      (error as { reason?: string }).reason === "modified-message-bytes");

  // Discovery is owner+wallet scoped, but signing stays bound to the session.
  session = "managed-session-b";
  const discovered = await trading.current("fixture-token", wallet, canaryAsset.assetId);
  assert.equal(discovered.operationId, first.operationId);
  assert.equal(discovered.canResumeSigning, false);
  await assert.rejects(trading.startSigning("fixture-token", wallet, first.operationId, first.commitment),
    /jupiter-order-unavailable/u);
  session = "managed-session-a";

  const submitted = await trading.submit("fixture-token", wallet, first.operationId, first.commitment, firstSigned.signed);
  assert.equal(submitted.status, "finalized");
  assert.equal(submitted.providerStatus, "succeeded");
  assert.equal(submitted.commitment, first.commitment);
  assert.equal(submitted.messageCommitment, firstSigned.signing.messageCommitment);
  assert.equal(submitted.providerResult?.outputAtoms, "2790000");
  const [firstStored] = await sql`SELECT status, message_commitment, execute_result
    FROM debro_transactions.jupiter_managed_orders WHERE id = ${first.operationId}`;
  assert.equal(firstStored.status, "succeeded");
  assert.equal(firstStored.message_commitment, firstSigned.signing.messageCommitment);
  assert.equal(firstStored.execute_result.outputAtoms, "2790000");
  session = "managed-session-b";
  const observed = await trading.status("fixture-token", wallet, first.operationId);
  assert.ok(observed);
  assert.equal(observed.providerStatus, "succeeded");
  assert.equal(observed.messageCommitment, firstSigned.signing.messageCommitment);
  assert.equal(observed.providerResult?.signature, getBase58Decoder().decode(new Uint8Array(64).fill(4)));

  // 2. An abandoned, unsubmitted order can be dismissed from another session.
  const second = await prepare("managed-key-2");
  await signOrder(second.operationId, second.commitment);
  session = "managed-session-a";
  const dismissed = await trading.dismiss("fixture-token", wallet, second.operationId);
  assert.equal(dismissed.status, "expired");
  assert.match(String(dismissed.providerMessage), /dismissed before submission/u);
  assert.equal((await trading.current("fixture-token", wallet, canaryAsset.assetId)).operationId, null);
  const [secondStored] = await sql`SELECT status, submission_id FROM debro_transactions.jupiter_managed_orders
    WHERE id = ${second.operationId}`;
  assert.equal(secondStored.status, "unavailable");
  assert.equal(secondStored.submission_id, null);

  // 3. A recovered on-chain success keeps amounts explicitly unknown.
  session = "managed-session-a";
  const third = await prepare("managed-key-3");
  const thirdSigned = await signOrder(third.operationId, third.commitment);
  const recovered = await trading.submit("fixture-token", wallet, third.operationId, third.commitment, thirdSigned.signed);
  assert.equal(statusLookups, 1);
  assert.equal(recovered.status, "finalized");
  assert.equal(recovered.providerStatus, "succeeded");
  assert.equal(recovered.summary?.output, undefined);
  assert.equal(recovered.summary?.input, "10");
  assert.equal(recovered.providerResult?.inputAtoms, undefined);
  assert.equal(recovered.providerResult?.outputAtoms, undefined);
  const [thirdStored] = await sql`SELECT execute_result FROM debro_transactions.jupiter_managed_orders
    WHERE id = ${third.operationId}`;
  assert.equal("inputAtoms" in thirdStored.execute_result, false);
  assert.equal("outputAtoms" in thirdStored.execute_result, false);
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
      "0004_canary_investment_lifecycle", "0008_canary_consent_provenance", "0011_jupiter_managed_orders"]) await apply(name);
    await sql`INSERT INTO debro_transactions.canary_environment VALUES ('gecko-mainnet', ${walletNetworks.mainnet.genesis}, 'fixture')`;
    await assert.rejects(assertCanarySchema(sql, true), /canary-journal-migration-required/u);
    await t.test("the normal read-only planner works on the existing Preview schema", async () => {
      const fixture = planningFixture({ nativeBalance: 3_000_000 });
      const storage = await openCanaryStorage(sql, "fixture", fixture.now);
      const reader = fixture.makeReader(storage.heldAtoms);
      const plan = await reader.planTicket("fixture-token", taker, canaryAsset, "buy", "5000000");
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

  await t.test("runtime checks quota and append-only consent grants with a least-privilege runtime role", async () => {
    await sql.begin(async tx => {
      await tx`CREATE ROLE d4a_fixture_runtime`;
      await tx`GRANT USAGE ON SCHEMA debro_transactions TO d4a_fixture_runtime`;
      await tx`GRANT SELECT, INSERT ON debro_transactions.jupiter_main_quota TO d4a_fixture_runtime`;
      await tx`GRANT SELECT, INSERT ON debro_transactions.canary_approval_seals TO d4a_fixture_runtime`;
      await tx`GRANT SELECT, INSERT ON debro_transactions.canary_finalized_receipts TO d4a_fixture_runtime`;
      await tx`GRANT SELECT ON debro_transactions.canary_legacy_provenance TO d4a_fixture_runtime`;
      await tx`GRANT SELECT, INSERT ON debro_transactions.canary_reviews TO d4a_fixture_runtime`;
      await tx`GRANT SELECT, INSERT, UPDATE ON debro_transactions.jupiter_managed_orders TO d4a_fixture_runtime`;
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
      const shared = postgresJupiterQuota(sql, "fixture-orphan:main");
      const resumed = createJupiterCoordinator(postgresJupiterQuota(other, "fixture-orphan:main"), 10);
      const original = createJupiterCoordinator(shared, 10);
      assert.equal(await original.acquire("orphan", false, signal), null);
      await shared(state => { state.active.orphan = 0; });
      assert.equal(await resumed.acquire("recheck", false, signal), null);
      const receivedAt = Date.now();
      await original.release("orphan", 429, new Headers({ "retry-after": "30" }), receivedAt, true);
      await original.release("orphan", 429, new Headers({ "retry-after": "30" }), receivedAt, true);
      const deferred = await resumed.acquire("after-cooldown", false, signal);
      assert.ok(deferred && deferred.retryAt >= receivedAt + 30_000);
      const lateStore = postgresJupiterQuota(sql, "fixture-very-late:main");
      const late = createJupiterCoordinator(lateStore, 10);
      const lateOther = createJupiterCoordinator(postgresJupiterQuota(other, "fixture-very-late:main"), 10);
      assert.equal(await late.acquire("old", false, signal), null);
      await lateStore(state => { state.active.old = 0; });
      assert.equal(await lateOther.acquire("probe", false, signal), null);
      await lateStore(state => { if (state.orphan?.old) state.orphan.old.until = 0; });
      await lateOther.release("probe", 200, new Headers());
      await lateOther.acquire("prune", false, signal);
      assert.equal(await lateStore(state => state.orphan?.old), undefined);
      await late.release("old", 503, new Headers({ "retry-after": "3600" }), receivedAt, true);
      const longDeferred = await lateOther.acquire("later", false, signal);
      assert.ok(longDeferred && longDeferred.retryAt >= receivedAt + 3_600_000);
    } finally {
      await other.end();
    }
  });

  await t.test("optional market instances share admission and cooldown in the existing quota table", async () => {
    const other = connect();
    try {
      const scope = "fixture-market-organization:main";
      const first = createJupiterCoordinator(postgresJupiterQuota(sql, scope), 5);
      const second = createJupiterCoordinator(postgresJupiterQuota(other, scope), 5);
      const signal = new AbortController().signal;
      const target = new URL("https://api.jup.ag/price/v3?ids=fixture");
      const parse = (response: Response): Promise<unknown> => response.json();
      const marketHeaders = { "x-api-key": "fixture-key" };
      const request = (coordinator: typeof first) => createJupiterOptionalGet({
        coordinator,
        fetcher: async () => Response.json({ fixture: true }),
      });
      const a = request(first);
      const b = request(second);
      const reads = await Promise.all([a, b, a, b, a, b].map(get => get(target, marketHeaders, signal, parse)));
      assert.equal(reads.filter(result => result.kind === "ok").length, 4);
      assert.equal(reads.filter(result => result.kind === "unavailable" && result.reason === "rate-limited").length, 2);
      assert.equal(await second.acquire("interactive-reserved-slot", false, signal), null);

      const cooldownScope = "fixture-market-cooldown:main";
      const limited = createJupiterCoordinator(postgresJupiterQuota(sql, cooldownScope), 5);
      const otherInstance = createJupiterCoordinator(postgresJupiterQuota(other, cooldownScope), 5);
      const throttle = createJupiterOptionalGet({
        coordinator: limited,
        fetcher: async () => new Response(null, { status: 429, headers: { "retry-after": "60" } }),
      });
      const remote = createJupiterOptionalGet({
        coordinator: otherInstance,
        fetcher: async () => { assert.fail("shared cooldown allowed an upstream dispatch"); },
      });
      const result = await throttle(target, marketHeaders, signal, parse);
      const deferred = await remote(target, marketHeaders, signal, parse);
      assert.equal(result.kind, "unavailable");
      assert.equal(deferred.kind, "unavailable");
      if (result.kind === "unavailable" && deferred.kind === "unavailable") {
        assert.equal(deferred.reason, "rate-limited");
        assert.equal(deferred.retryAt, result.retryAt);
      }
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
    const owner = { userId: fixture.userId, sessionId: "fixture", wallet: taker };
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
    const order = await service.prepareReview(walletToken, taker, canaryAsset, options?.sell ? "sell" : "buy", amount, undefined, slippage);
    assert.ok("execution" in order);
    const review = await storage.saveReview(order, "first-exact-review", slippage);
    assert.ok(review.messageCommitment);
    async function signReview(next: typeof review, derived = false, investment = service,
      options: { response?: "transaction" | "signature"; beforeWalletResponse?: () => void } = {}) {
      const { operationId, commitment } = next;
      if (!derived) {
        await assert.rejects(investment.startSigning(walletToken, taker, operationId), /signing-unavailable/u);
        await assert.rejects(investment.approve(walletToken, taker, operationId, "0".repeat(64)), /changed-canary-review/u);
        const approved = await Promise.all([investment.approve(walletToken, taker, operationId, commitment),
          investment.approve(walletToken, taker, operationId, commitment)]);
        assert.deepEqual(approved.map(row => row.status), ["prepared", "prepared"]);
      }
      const simulationsAtApproval = fixture.simulations.length;
      const packet = await investment.startSigning(walletToken, taker, operationId);
      assert.equal(fixture.simulations.length, simulationsAtApproval, "signing must reuse approved simulation");
      assert.equal(packet.messageCommitment, next.messageCommitment);
      const chain = "solana:mainnet" as const;
      const feature = "solana:signTransaction" as const;
      const signer = (transaction: Uint8Array, response: "transaction" | "signature" = "transaction") => {
        const parsed = decodeV0Transaction(Buffer.from(transaction).toString("base64"));
        const bytes = Buffer.from(transaction);
        sign(null, parsed.messageBytes, fixtureKey(2)).copy(bytes, 1 + 64 * parsed.signers.indexOf(taker));
        if (response === "signature") {
          const index = parsed.signers.indexOf(taker);
          return { signedTransaction: Uint8Array.from(bytes.subarray(1 + 64 * index, 1 + 64 * (index + 1))) };
        }
        return { signedTransaction: Uint8Array.from(bytes) };
      };
      const signOnly = (messageCommitment: string) => signApprovedPrivyTransaction({
        wallet: { address: taker, standardWallet: { version: "1.0.0", name: "Synthetic wallet", icon: "data:image/svg+xml;base64,AA==",
          chains: [chain], accounts: [{ address: taker, publicKey: getAddressEncoder().encode(taker) as Uint8Array, chains: [chain], features: [feature] }],
          features: { [feature]: { version: "1.0.0", supportedTransactionVersions: [0], signTransaction: async () => [] } } },
        async signTransaction({ transaction }) {
          options.beforeWalletResponse?.();
          return signer(Uint8Array.from(transaction), options.response);
        } },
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
      assert.equal(fixture.simulations.length, simulationsAtApproval, "submission must reuse approved simulation");
      assert.equal(results.filter(row => row.status === "fulfilled").length, 1, JSON.stringify(results));
      assert.equal((await storage.operation(owner, operationId)).status, "pending");
      return { packet: packet.transaction, signed: submitted };
    }
    return { fixture, order, review, owner, storage, service, signReview, build, walletToken, dispatches: () => dispatches };
  }

  type LegacyWriter = Omit<Awaited<ReturnType<typeof openCanaryStorage>>, "reserveApproved" | "investmentHistory"> & {
    reserveApproved(owner: Parameters<Awaited<ReturnType<typeof openCanaryStorage>>["reserveApproved"]>[0],
      operationId: string, commitment: string, balance: Parameters<Awaited<ReturnType<typeof openCanaryStorage>>["reserveApproved"]>[3],
      deadline: number): Promise<unknown>;
  };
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
      "mainnet-canary.mts": `export const canaryPolicy = { version: "gecko-mainnet-draft-2",
        maximumOrders: 2, campaignCapitalAtoms: "10000000", maximumSettledVolumeUsdcAtoms: "22000000" };
        export const liveCanaryProfile = "mainnet-jupiterz-sponsored-v1";`,
      "investment-execution-policy.mts": `export function checkExecutionOrder() { throw new Error("unused legacy writer path"); }
        export function withinInvestmentAuthorization() { throw new Error("unused legacy writer path"); }`,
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
          "0007_jupiter_main_quota", "0011_jupiter_managed_orders"]) await migration.unsafe(await readFile(new URL(`../db/migrations/${name}.sql`, import.meta.url), "utf8"));
      } finally {
        migration.release();
      }
      const appId = "legacy-fixture";
      await legacy`INSERT INTO debro_transactions.canary_environment VALUES ('gecko-mainnet', ${walletNetworks.mainnet.genesis}, ${appId})`;
      const time = now;
      const original = await import(pathToFileURL(join(writerDir, "canary-storage.mts")).href) as { openCanaryStorage: (...args: Parameters<typeof openCanaryStorage>) => Promise<LegacyWriter> };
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
        profile: "mainnet-jupiterz-sponsored-v1", policy: "gecko-mainnet-draft-2", eligibleForExecution: false,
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
      const history = await current.investmentHistory(historicalOwner, canaryAsset.mint, null);
      assert.equal(history.trades.length, 1);
      assert.equal(history.trades[0].id, historicalReview.operationId);
      assert.equal(history.trades[0].investment.signature, historicalReconciliation.signature);
      assert.equal(history.trades[0].investment.usdc, "1");
      assert.equal(history.trades[0].investment.nativeCosts, null);
      assert.equal(history.trades[0].blockTimeMs, null);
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
        userNetworkLamports: "5000", userSetupLamports: "1559560",
        portfolioEffects: { wallet: taker, sol: { before: "10000000", after: "8435440" }, tokens: [{ address: output.ata,
          before: null, after: { owner: taker, mint: output.mint, program: output.tokenProgram, decimals: output.decimals, atoms: "286420" } }] } };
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
      const saleFixture = planningFixture({ sell: true, existing: true, managed: true,
        avoidSponsoredFallback: true, nativeBalance: 3_000_000, quotedOutput: "2000000", platformFeeBps: 10, sharedRoute: true });
      saleFixture.advance(2_100);
      const walletToken = "synthetic-session";
      const saleOwner = { userId: saleFixture.userId, sessionId: "fixture", wallet: taker };
      const saleStorage = await openCanaryStorage(legacy, appId, saleFixture.now);
      const saleService = createCanaryInvestment(saleFixture.config, saleFixture.makeReader(saleStorage.heldAtoms),
        saleStorage, saleFixture.rpc, async () => ({ kind: "ambiguous", reason: "timeout" }), saleFixture.now);
      const saleOrder = await saleService.prepareReview(walletToken, taker, canaryAsset, "sell", "286420");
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
      const saleHistory = await saleStorage.investmentHistory(saleOwner, canaryAsset.mint, null);
      const saleTrade = saleHistory.trades.find(trade => trade.id === saleReview.operationId);
      assert.equal(saleTrade?.investment.usdc, "1.998999");
      assert.equal(saleTrade?.investment.outputFee, "0.002001");
      // Legacy provenance never authorizes a new reservation, signature or dispatch.
      await assert.rejects(current.startSigning(owner, review.operationId, review.commitment), /historical-review-not-authorizing/u);
      await assert.rejects(current.reserveApproved(owner, review.operationId, review.commitment, balance, undefined as never),
        /historical-review-not-authorizing/u);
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

  await t.test("two authenticated wallets independently sell existing shares and repeat buys and sells", async () => {
    const ordered = new Map<string, { id: string; slot: string }[]>();
    for (let index = 0; index < 17; index++) {
      const direction = index % 2 === 0 ? "sell" : "buy";
      const amount = String(15_000_000 + index);
      const flows = await Promise.all([defaultAccounts, otherAccounts].map(async accounts => {
        const { taker: wallet, asset, userId } = accounts;
        const fixture = planningFixture({ accounts, sell: direction === "sell", managed: true, existing: true,
          nativeBalance: 3_000_000, avoidSponsoredFallback: true, spendable: "45000000",
          requestSuffix: `-${index}-${accounts.seed}` });
        fixture.advance(index * 2_000);
        const storage = await openCanaryStorage(sql, "fixture", fixture.now);
        const reader = fixture.makeReader(storage.heldAtoms);
        const user = { userId, sessionId: "fixture", wallet };
        let dispatches = 0;
        const service = createCanaryInvestment(fixture.config, reader, storage, fixture.rpc, async () => {
          dispatches++;
          return { kind: "ambiguous", reason: "timeout" };
        }, fixture.now);
        const session = "synthetic-session";
        const order = await service.prepareReview(session, wallet, asset, direction, amount);
        assert.equal(order.terms.assetMint, asset.mint);
        const key = `shared-review-${index}`;
        const review = await storage.saveReview(order, key);
        assert.equal((await storage.getReviewByRequest(user, key))?.operationId, review.operationId);
        assert.equal(await storage.getReviewByRequest({ ...user, sessionId: "another-session" }, key), null);
        assert.equal(await storage.getReviewByRequest({ ...user, userId: "did:privy:shared" }, key), null);
        await assert.rejects(service.approve("other-user-same-wallet", wallet, review.operationId, review.commitment), /unavailable-canary-review/u);
        await assert.rejects(service.prepareReview(session, accounts === defaultAccounts ? otherWallet : taker, asset,
          direction, amount), /wallet_not_associated/u);
        await assert.rejects(service.prepareReview(session, wallet, asset, direction, "45000001"), /insufficient_balance/u);
        await service.approve(session, wallet, review.operationId, review.commitment);
        await assert.rejects(service.reconcile("other-user-same-wallet", wallet, review.operationId), /canary-operation-unavailable/u);
        assert.equal(await storage.unresolved(user, asset.assetId), review.operationId);
        const packet = await service.startSigning(session, wallet, review.operationId);
        const bytes = Buffer.from(packet.transaction, "base64");
        const decoded = decodeV0Transaction(packet.transaction);
        sign(null, decoded.messageBytes, fixtureKey(accounts.seed)).copy(bytes, 1 + 64 * decoded.signers.indexOf(wallet));
        await service.submit(session, wallet, review.operationId, bytes.toString("base64"));
        assert.equal((await storage.operation(user, review.operationId)).status, "pending");
        assert.equal((await storage.investmentHistory(user, null, null)).trades.some(trade => trade.id === review.operationId), false);
        await fixture.land(packet.transaction, bytes.toString("base64"));
        return { user, storage, service, session, operationId: review.operationId, dispatches };
      }));
      for (const [position, flow] of flows.entries()) {
        assert.notEqual(flow.operationId, flows[1 - position].operationId);
        await assert.rejects(flow.service.reconcile(flow.session, flow.user.wallet, flows[1 - position].operationId),
          /canary-operation-unavailable/u);
        assert.equal((await flow.service.reconcile(flow.session, flow.user.wallet, flow.operationId)).status, "finalized");
        const row = await flow.storage.operation(flow.user, flow.operationId);
        assert.equal(row.reconciliation?.inputDebitAtoms, amount);
        assert.equal(row.reservation, "settled");
        assert.equal(flow.dispatches, 1);
        assert.ok(row.reconciliation?.slot);
        const entries = ordered.get(flow.user.wallet) ?? [];
        entries.push({ id: flow.operationId, slot: row.reconciliation.slot });
        ordered.set(flow.user.wallet, entries);
      }
    }
    const storage = await openCanaryStorage(sql, "fixture");
    for (const { userId, taker: wallet, asset } of [defaultAccounts, otherAccounts]) {
      const first = await storage.investmentHistory({ userId, wallet }, asset.mint, null);
      assert.equal(first.trades.length, 15);
      assert.ok(first.nextCursor);
      const second = await storage.investmentHistory({ userId, wallet }, asset.mint, parseHistoryCursor(first.nextCursor));
      assert.equal(second.trades.length, 2);
      assert.equal(second.nextCursor, null);
      const expected = ordered.get(wallet)!.sort((a, b) =>
        a.slot === b.slot ? b.id.localeCompare(a.id) : Number(BigInt(b.slot) - BigInt(a.slot)));
      assert.deepEqual([...first.trades, ...second.trades].map(trade => trade.id), expected.map(entry => entry.id));
      assert.deepEqual((await storage.investmentHistory({ userId: "other-user", wallet }, null, null)).trades, []);
      assert.deepEqual((await storage.investmentHistory({ userId, wallet }, walletNetworks.mainnet.usdcMint, null)).trades, []);
      assert.deepEqual((await storage.investmentHistory({ userId, wallet: wallet === taker ? otherWallet : taker }, null, null)).trades, []);
    }
    const [receipts] = await sql`SELECT count(*)::int AS count FROM debro_transactions.canary_finalized_receipts`;
    assert.equal(receipts.count, 34);
  });

  await t.test("history groups verified funding legs and preserves unavailable evidence", async () => {
    const storage = await openCanaryStorage(sql, "fixture");
    const user = { userId: "history-fixture", wallet: taker };
    const usdc = walletNetworks.mainnet.usdcMint;
    const mint = canaryAsset.mint;
    async function insertLeg(index: number, kind: "funding" | "investment", fundingId?: string, debitAtoms = "250000",
      state: "finalized" | "failed" = "finalized") {
      const id = randomUUID(), attempt = randomUUID();
      const signature = getBase58Decoder().decode(new Uint8Array(64).fill(index));
      const requestId = `history-fixture-${index}`, message = digest(requestId);
      const funding = kind === "funding";
      const payload = { order: { terms: { assetMint: mint, assetDecimals: 8,
        quantityScale: { numerator: "1", denominator: "100000000" } } } };
      const commitment = canonicalDigest({ reviewId: id, payload });
      const leg = funding ? { kind } : { kind, fundingId: fundingId!,
        fundingEvidence: { debitAtoms, creditLamports: "1000000", slot: "290" } };
      const approval = { terms: { operationId: id, userId: user.userId, wallet: user.wallet, network: "mainnet",
        inputAtoms: "1", messageCommitment: message, providerRequestId: requestId, leg } };
      const projection = { ...approval.terms, direction: "buy", inputMint: usdc, outputMint: funding ? SOL_FEE_MINT : mint };
      const slot = funding ? "290" : "300";
      const debit = funding ? "250000" : "2000000", credit = funding ? "1000000" : "445566";
      const receiptState = state === "finalized" ? "finalized-success" : "finalized-failure";
      const evidence = { kind: receiptState, signature, slot, blockTimeMs: now,
        inputDebitAtoms: debit, outputCreditAtoms: credit, userNetworkLamports: "5000", userSetupLamports: "0",
        platformFeeAtoms: funding ? "0" : "12" };
      await sql.begin(async tx => {
        await tx`INSERT INTO debro_transactions.canary_reviews
          (id, environment, user_id, session_id, wallet, idempotency_key, expires_at_ms, commitment, payload)
          VALUES (${id}, 'gecko-mainnet', ${user.userId}, 'old-session', ${user.wallet}, ${requestId}, ${now + 1000},
            ${commitment}, ${tx.json(payload)})`;
        await tx`INSERT INTO debro_transactions.canary_approval_seals
          (environment, review_id, intent_id, commitment, projection, projection_commitment, message_commitment, effect_commitment, sealed_at_ms)
          VALUES ('gecko-mainnet', ${id}, ${id}, ${commitment}, ${tx.json(projection)}, ${canonicalDigest(projection)}, ${message}, ${message}, ${now})`;
        await tx`INSERT INTO debro_transactions.intents
          (id, user_id, wallet, network, idempotency_key, provider_request_id, payload_hash, message_commitment,
            account_commitment, effect_commitment, bounds, status, created_at_ms, updated_at_ms, expires_at_ms, reserved_day, settled_day,
            reservation, attempt_id, signature, submission_at_ms, reconciliation, canary_policy, canary_review_id,
            approval, signer_slots, spend_atoms, spend_account)
          VALUES (${id}, ${user.userId}, ${user.wallet}, 'mainnet', ${requestId}, ${requestId}, ${commitment}, ${message}, ${message},
            ${message}, '{}', ${state}, ${now}, ${now}, ${now + 1000}, '2026-01-01', '2026-01-01', 'settled', ${attempt},
            ${signature}, ${now}, ${tx.json(evidence)}, 'fixture', ${id}, ${tx.json(approval)}, ${tx.json([signature, signature])}, 1, ${user.wallet})`;
        await tx`INSERT INTO debro_transactions.canary_finalized_receipts
          (environment, operation_id, attempt_id, signature, slot, state, input_debit, output_credit, user_network_lamports,
            user_setup_lamports, reconciliation, recorded_at_ms)
          VALUES ('gecko-mainnet', ${id}, ${attempt}, ${signature}, ${slot}, ${receiptState}, ${debit}, ${credit}, '5000', '0', ${tx.json(evidence)}, ${now})`;
      });
      return { id, signature };
    }
    const funding = await insertLeg(31, "funding");
    const completed = await insertLeg(32, "investment", funding.id);
    const standalone = await insertLeg(33, "funding");
    const incompleteEvidence = await insertLeg(34, "investment", standalone.id, "200000");
    await insertLeg(35, "investment", randomUUID(), "250000", "failed");
    const { trades } = await storage.investmentHistory(user, mint, null);
    assert.equal(trades.length, 2);
    const multi = trades.find(trade => trade.id === completed.id);
    assert.equal(multi?.blockTimeMs, now);
    assert.equal(multi?.quantity, "0.00445566");
    assert.deepEqual(multi?.investment, { signature: completed.signature, usdc: "2", nativeCosts: "0.000005", outputFee: "0.00000012" });
    assert.deepEqual(multi?.funding, { signature: funding.signature, usdc: "0.25", nativeCosts: "0.000005", solReceived: "0.001" });
    assert.equal(trades.find(trade => trade.id === incompleteEvidence.id)?.funding, null);
  });

  await t.test("approved lifecycle reuses simulation through signing and single dispatch", async () => {
    const flow = await setup({ managed: true, nativeBalance: 3_000_000, avoidSponsoredFallback: true });
    const reviewSimulations = flow.fixture.simulations.length;
    assert.ok(reviewSimulations > 0);
    const signed = await flow.signReview(flow.review);
    assert.ok(flow.fixture.simulations.length > reviewSimulations, "approval refreshes simulation");
    assert.equal(flow.dispatches(), 1);
    assert.ok(signed.signed);
  });

  await t.test("approved signing rejects changed funds and wallet", async () => {
    const flow = await setup({ managed: true, nativeBalance: 3_000_000, avoidSponsoredFallback: true });
    const { fixture, service, walletToken, review } = flow;
    await service.approve(walletToken, taker, review.operationId, review.commitment);
    const count = fixture.simulations.length;
    await assert.rejects(service.startSigning(walletToken, key(99), review.operationId));
    fixture.setSpendable("0");
    await assert.rejects(service.startSigning(walletToken, taker, review.operationId), /funds/u);
    fixture.setSpendable("50000000");
    fixture.setNativeBalance(0);
    await assert.rejects(service.startSigning(walletToken, taker, review.operationId), /native-funds/u);
    assert.equal(fixture.simulations.length, count);
    assert.equal(flow.dispatches(), 0);
  });

  await t.test("direct user-funded managed buy records setup, fees and actual output", async () => {
    const flow = await setup({ managed: true, nativeBalance: 3_000_000, avoidSponsoredFallback: true });
    const { fixture, review, storage, owner, walletToken } = flow;
    assert.equal(review.execution?.kind, "direct");
    const signed = await flow.signReview(review);
    await fixture.land(signed.packet, signed.signed, -BigInt(1));
    const disabled = () => createCanaryInvestment({ ...fixture.config, tradingEnabled: false }, fixture.makeReader(storage.heldAtoms), storage, fixture.rpc, async () => {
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

  await t.test("input-mint fees stay inside consented debit through finalized recovery", async () => {
    for (const sell of [false, true]) {
      const flow = await setup({ sell, managed: true, existing: true, nativeBalance: 3_000_000,
        avoidSponsoredFallback: true, platformFeeBps: 10, inputFee: true });
      const signed = await flow.signReview(flow.review);
      await flow.fixture.land(signed.packet, signed.signed);
      for (let i = 0; i < 3; i++) await flow.service.reconcile(flow.walletToken, taker, flow.review.operationId);
      const row = await flow.storage.operation(flow.owner, flow.review.operationId);
      assert.equal(row.status, "finalized");
      assert.equal(row.reconciliation?.inputDebitAtoms, flow.order.inputAtoms);
      assert.equal(flow.dispatches(), 1);
    }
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
    await assert.rejects(service.prepareReview(walletToken, taker, canaryAsset, "sell", "10000001"));
    const signed = await flow.signReview(review);
    await fixture.land(signed.packet, signed.signed, BigInt(100));
    await service.reconcile(walletToken, taker, review.operationId);
    const result = await storage.operation(owner, review.operationId);
    assert.equal(result.status, "finalized");
    assert.equal(result.reconciliation?.inputDebitAtoms, "10000000");
    assert.equal(result.reconciliation?.outputCreditAtoms, "2799100");
    const { trades } = await storage.investmentHistory(owner, canaryAsset.mint, null);
    assert.equal(trades.length, 1);
    assert.equal(trades[0].side, "sell");
    assert.equal(trades[0].quantity, "0.1");
    assert.equal(trades[0].investment.usdc, "2.7991");
    assert.equal(trades[0].investment.signature, result.signature);
    assert.equal(trades[0].blockTimeMs, result.reconciliation?.blockTimeMs ?? null);
    assert.equal(trades[0].funding, undefined);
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

  await t.test("external raw signature submits once after local review freshness expires", async () => {
    const flow = await setup({ managed: true, existing: true, avoidSponsoredFallback: true, nativeBalance: 3_000_000,
      longWindow: true }, "1000000");
    const { fixture, review, service, storage, owner } = flow;
    await service.approve(flow.walletToken, taker, review.operationId, review.commitment);
    const { signed } = await flow.signReview(review, true, service, {
      response: "signature", beforeWalletResponse: () => fixture.advance(35_000),
    });
    assert.equal((await storage.operation(owner, review.operationId)).status, "pending");
    assert.equal(flow.dispatches(), 1);
    assert.equal(decodeV0Transaction(signed).signers.includes(taker), true);
  });

  await t.test("approved signing lifetime remains bounded by Jupiter RFQ expiry", async () => {
    const flow = await setup({ existing: true, avoidSponsoredFallback: true, nativeBalance: 3_000_000 }, "1000000");
    const providerExpiry = flow.order.inspection.providerExpiresAt;
    assert.equal(typeof providerExpiry, "number");
    await flow.service.approve(flow.walletToken, taker, flow.review.operationId, flow.review.commitment);
    const [intent] = await sql`SELECT created_at_ms, expires_at_ms FROM debro_transactions.intents WHERE id = ${flow.review.operationId}`;
    assert.equal(Number(intent.expires_at_ms),
      Math.min(Number(intent.created_at_ms) + canaryApprovedOperationLifetimeMs, providerExpiry!));
  });

  await t.test("restores an expired signing intent after reload with execution disabled", async () => {
    const flow = await setup({ managed: true, existing: true, avoidSponsoredFallback: true, nativeBalance: 3_000_000,
      longWindow: true }, "1000000");
    const { fixture, review, service, walletToken, storage } = flow;
    await service.approve(walletToken, taker, review.operationId, review.commitment);
    const signing = await Promise.allSettled([
      service.startSigning(walletToken, taker, review.operationId), service.startSigning(walletToken, taker, review.operationId),
    ]);
    assert.equal(signing.filter(result => result.status === "fulfilled").length, 1);
    assert.equal((await service.reconcile(walletToken, taker, review.operationId)).status, "signing");
    const before = (await sql`SELECT approval, canary_review_id FROM debro_transactions.intents WHERE id = ${review.operationId}`)[0];
    fixture.advance(canaryApprovedOperationLifetimeMs);
    await assert.rejects(service.startSigning(walletToken, taker, review.operationId),
      /expired-canary-order/u);
    const restarted = await openCanaryStorage(sql, "fixture", fixture.now);
    const reader = fixture.makeReader(restarted.heldAtoms);
    const disabled = createCanaryInvestment({ ...fixture.config, tradingEnabled: false,
    }, reader, restarted, fixture.rpc, async () => assert.fail("recovery cannot dispatch"), fixture.now);
    assert.equal(disabled.canConfirm(), false);
    assert.equal(await restarted.unresolved(flow.owner, canaryAsset.assetId), review.operationId);
    assert.equal(await restarted.unresolved({ ...flow.owner, userId: "another-owner" }, canaryAsset.assetId), null);
    assert.equal((await disabled.reconcile(walletToken, taker, review.operationId)).expiredUnsubmitted, true);
    assert.equal(await restarted.unresolved(flow.owner, canaryAsset.assetId), review.operationId);
    const after = (await sql`
      SELECT approval, canary_review_id, reservation, attempt_id, signature, submission_at_ms FROM debro_transactions.intents WHERE id = ${review.operationId}
    `)[0];
    assert.deepEqual(after, { ...before, reservation: "released", attempt_id: null, signature: null, submission_at_ms: null });
    assert.equal(await storage.heldAtoms({ environment: "gecko-mainnet", network: "mainnet", account: input.ata, observedAt: fixture.now() }), "0");
    fixture.replaceManagedOrder();
    const replacement = await storage.saveReview(await service.prepareReview(walletToken, taker, canaryAsset, "buy", "1000000"), "replacement-purchase");
    assert.notEqual(replacement.messageCommitment, review.messageCommitment);
    assert.equal((await service.approve(walletToken, taker, replacement.operationId, replacement.commitment)).status, "prepared");
    assert.equal(await storage.unresolved(flow.owner, canaryAsset.assetId), replacement.operationId);
    assert.equal(flow.dispatches(), 0);
  });

  await t.test("a lost executable review response replays the durable review without a provider request", async () => {
    const flow = await setup({ managed: true, existing: true, avoidSponsoredFallback: true, nativeBalance: 3_000_000,
      longWindow: true }, "1000000");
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

  await t.test("a claimed ambiguous submission retains its hold after the packet expires", async () => {
    const flow = await setup({ managed: true, existing: true, avoidSponsoredFallback: true, nativeBalance: 3_000_000,
      longWindow: true }, "1000000");
    const { fixture, review, storage, owner, service, walletToken } = flow;
    const { signed } = await flow.signReview(review);
    const claimed = await storage.operation(owner, review.operationId);
    assert.ok(claimed.attempt_id);
    fixture.advance(30_000);
    const restarted = await openCanaryStorage(sql, "fixture", fixture.now);
    assert.equal(await restarted.unresolved(owner, canaryAsset.assetId), review.operationId);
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
