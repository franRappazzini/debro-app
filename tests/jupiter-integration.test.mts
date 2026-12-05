import assert from "node:assert/strict";
import { createHash, createPrivateKey, createPublicKey, sign } from "node:crypto";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import postgres from "postgres";
import { address, getAddressEncoder, getBase58Decoder, getCompiledTransactionMessageEncoder } from "@solana/kit";
import { findAssociatedTokenPda } from "@solana-program/token";
import { tokenPrograms } from "../lib/xstocks/catalog.mts";
import { checkFinancialLimits, type UsdUpperBound } from "../lib/transactions/financial-limits.mts";
import { createOfflineJupiterAdapter, type OrderRequest } from "../lib/transactions/jupiter-adapter.mts";
import { validatedInvestmentDisplay } from "../lib/transactions/investment-preview.mts";
import { signPersistedFixture } from "../lib/transactions/fixture-workflow.mts";
import { TransactionRepository, type FixtureApproval } from "../lib/transactions/repository.mts";
import { openCanaryStorage } from "../lib/transactions/canary-storage.mts";
import { advanceManagedRecovery, discoverManagedOrder, initialRecoveryProgress, reconcileManagedOrder } from "../lib/transactions/jupiter-recovery.mts";
import { balanceEffectCommitment, cpiCommitment, readFinalizedBalanceEffects } from "../lib/transactions/jupiter-balance-effects.mts";
import { createCanaryInvestment } from "../lib/transactions/canary-investment.mts";
import { walletNetworks } from "../lib/portfolio/networks.mts";
import { decodeV0Transaction, inspectV0Transaction, validateWalletSignature } from "../lib/transactions/wire.mts";
import { canaryPolicy, liveCanaryProfile, type CanaryOrder } from "../lib/transactions/mainnet-canary.mts";
import type { ReconciliationEvidence } from "../lib/transactions/reconciliation.mts";
import { prepareOfflineJupiterIntent, SOL_FEE_MINT, type FixtureEconomics } from "../lib/transactions/jupiter-economics.mts";

const now = Date.parse("2026-12-02T12:00:00Z");
const usdc = address("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
const system = address("11111111111111111111111111111111");
const token = address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const key = (byte: number) => address(getBase58Decoder().decode(Buffer.alloc(32, byte)));
const swapProgram = key(9); // Deliberately synthetic. No Jupiter or liquidity program is being approved.
const [outputMint, source, destination, poolIn, poolOut, blockhash, maker, feeAccount] =
  [10, 11, 12, 13, 14, 15, 16, 17].map(key);
const fixtureKey = (seed: number) => createPrivateKey({ key: Buffer.concat([
  Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.alloc(32, seed),
]), format: "der", type: "pkcs8" });
const fixtureAddress = (privateKey: ReturnType<typeof fixtureKey>) => address(getBase58Decoder().decode(
  createPublicKey(privateKey).export({ type: "spki", format: "der" }).subarray(-32),
));
const privateFixtureKey = fixtureKey(20);
const wallet = fixtureAddress(privateFixtureKey);
const request: OrderRequest = {
  inputMint: usdc, outputMint, inputAtoms: "1000000", taker: wallet, maxSlippageBps: 50, maxPriceImpactBps: 100,
};

function fixture(partial = false, nonce = 0, walletAddress = wallet) {
  const wallet = walletAddress;
  const accounts = [wallet, ...(partial ? [maker] : []), source, destination, poolIn, poolOut, feeAccount, swapProgram, token, ...(!partial ? [maker] : [])];
  const count = partial ? 2 : 1;
  const instructions = [{ programAddressIndex: accounts.indexOf(swapProgram),
    accountIndices: [wallet, source, destination, poolIn, poolOut, feeAccount, token, maker].map(key => accounts.indexOf(key)),
    data: Uint8Array.of(42, 1, 2, nonce) }];
  const messageBytes = Buffer.from(getCompiledTransactionMessageEncoder().encode({
    version: 0, header: { numSignerAccounts: count, numReadonlySignerAccounts: count - 1, numReadonlyNonSignerAccounts: partial ? 2 : 3 },
    staticAccounts: accounts, lifetimeToken: blockhash, instructions,
  }));
  const packet = Buffer.concat([Buffer.of(count), Buffer.alloc(count * 64), messageBytes]);
  const messageCommitment = createHash("sha256").update(messageBytes).digest("hex");
  const wire = { feePayer: wallet, signers: accounts.slice(0, count), recentBlockhash: blockhash };
  const raw = {
    router: "metis", requestId: "fixture-" + nonce, inputMint: usdc, outputMint, inAmount: "1000000", outAmount: "200",
    otherAmountThreshold: "199", transaction: packet.toString("base64"), transactionVersion: 0, taker: wallet,
    swapMode: "ExactIn", slippageBps: 50, priceImpact: -0.5, lastValidBlockHeight: "121",
    feeMint: usdc, feeBps: 10, platformFee: { amount: "1000", feeMint: usdc, feeBps: 10 },
    signatureFeeLamports: 5000, signatureFeePayer: wallet, prioritizationFeeLamports: 200,
    prioritizationFeePayer: wallet, rentFeeLamports: 0, rentFeePayer: null, gasless: false,
  };
  const state = (address: string, lamports: string, mint?: string, authority = wallet, atoms = "0") => ({
    address, lamports, programOwner: mint ? token : system, nonBalanceDataHash: "0".repeat(64),
    ...(mint ? { token: { mint, authority, atoms } } : {}),
  });
  const transferData = (atoms: bigint) => {
    const bytes = Buffer.alloc(9);
    bytes[0] = 3;
    bytes.writeBigUInt64LE(atoms, 1);
    return bytes.toString("hex");
  };
  const inner = [
    { parent: 0, instruction: { program: token, accounts: [source, poolIn, wallet], dataHex: transferData(BigInt(999000)) } },
    { parent: 0, instruction: { program: token, accounts: [poolOut, destination, maker], dataHex: transferData(BigInt(200)) } },
    { parent: 0, instruction: { program: token, accounts: [source, feeAccount, wallet], dataHex: transferData(BigInt(1000)) } },
  ];
  const evidence: FixtureEconomics = {
    wire,
    lifetime: { network: "mainnet", blockHeight: "120", lastValidBlockHeight: "121", observedAt: now, expiresAt: now + 1000 },
    plan: {
      router: "metis", messageCommitment,
      accounts: accounts.map((address, i) => ({ address, signer: i < count, writable: address !== maker && i < accounts.length - (partial ? 2 : 3) })),
      topLevel: [{ program: swapProgram, accounts: instructions[0].accountIndices.map(index => accounts[index]), dataHex: Buffer.from(instructions[0].data).toString("hex") }],
      inner, inputAccount: source, outputAccount: destination,
      transfers: [{ from: source, to: poolIn, mint: usdc, atoms: "999000" },
        { from: poolOut, to: destination, mint: outputMint, atoms: "200" }],
      platformFee: { from: source, to: feeAccount, mint: usdc, atoms: "1000" },
      feeBps: 10, benchmarkOutputAtoms: "201",
      enforcedMinimumOutputAtoms: "199", maximumOutputAtoms: "205", maxFeeLamports: "6000",
    },
    mints: new Map([usdc, outputMint].map(address => [address, { address, initialized: true, programOwner: token }])),
    simulation: {
      network: "mainnet", messageCommitment, observedAt: now, succeeded: true, inner,
      signatureFeeLamports: "5000", priorityFeeLamports: "200",
      before: [state(wallet, "10000"), ...(partial ? [state(maker, "1")] : []), state(source, "1", usdc, wallet, "1000000"),
        state(destination, "1", outputMint), state(poolIn, "1", usdc, maker), state(poolOut, "1", outputMint, maker, "400"),
        state(feeAccount, "1", usdc, maker), state(swapProgram, "1"), state(token, "1"), ...(!partial ? [state(maker, "1")] : [])],
      after: [state(wallet, "4800"), ...(partial ? [state(maker, "1")] : []), state(source, "1", usdc),
        state(destination, "1", outputMint, wallet, "200"), state(poolIn, "1", usdc, maker, "999000"),
        state(poolOut, "1", outputMint, maker, "200"), state(feeAccount, "1", usdc, maker, "1000"),
        state(swapProgram, "1"), state(token, "1"), ...(!partial ? [state(maker, "1")] : [])],
    },
    valuations: new Map([[usdc, "102"], [outputMint, "500000"], [SOL_FEE_MINT, "30"]].map(([mint, microdollarNumerator]) =>
      [mint, { mint, network: "mainnet", observedAt: now, expiresAt: now + 1000, microdollarNumerator, atomDenominator: "100" }])),
    dailyUsage: { userId: "fixture-user", utcDay: "2026-12-02", microdollars: "0" },
  };
  return { raw, wire, packet, evidence, messageBytes, messageCommitment };
}

process.env.JUPITER_API_KEY = "synthetic-fixture-key";

const respond = (body: unknown, status = 200) => createOfflineJupiterAdapter(async () => ({ status, body }));
const readFixture = (data = fixture()) => respond(data.raw).order(request, now, data.wire);

async function investmentFixture({ direction = "buy", max = false, create = false, takerSol = 0,
  nonce = 0, clock = now, userId = "investor", presigned = false, extraFunds = 100 }: {
    direction?: "buy" | "sell"; max?: boolean; create?: boolean; takerSol?: number;
    nonce?: number; clock?: number; userId?: string; presigned?: boolean; extraFunds?: number;
  } = {}) {
  const marketKey = fixtureKey(21);
  const sponsorKey = fixtureKey(22);
  const market = fixtureAddress(marketKey);
  const sponsor = fixtureAddress(sponsorKey);
  const isBuy = direction === "buy";
  const stock = { mint: outputMint, decimals: 8, program: tokenPrograms[1] };
  const cash = { mint: usdc, decimals: 6, program: token };
  const [input, output] = isBuy ? [cash, stock] : [stock, cash];
  const ata = async (owner: string, mint: typeof input) => (await findAssociatedTokenPda({
    owner: address(owner), mint: mint.mint, tokenProgram: address(mint.program),
  }))[0];
  const [source, destination, marketInput, marketOutput] = await Promise.all([
    ata(wallet, input), ata(wallet, output), ata(market, input), ata(market, output),
  ]);
  const accounts = [market, sponsor, wallet, source, destination, marketInput, marketOutput,
    swapProgram, address(input.program), address(output.program), input.mint, output.mint, system];
  const data = Buffer.from([42, nonce]);
  const ix = { programAddressIndex: 7, accountIndices: [0, 1, 2, 3, 4, 5, 6, 8, 9, 10, 11, 12], data };
  const message = Buffer.from(getCompiledTransactionMessageEncoder().encode({
    version: 0, header: { numSignerAccounts: 3, numReadonlySignerAccounts: create ? 1 : 2, numReadonlyNonSignerAccounts: 6 },
    staticAccounts: accounts, lifetimeToken: blockhash, instructions: [ix],
  }));
  const messageCommitment = createHash("sha256").update(message).digest("hex");
  const packet = Buffer.concat([Buffer.of(3), Buffer.alloc(192), message]);
  if (presigned) sign(null, message, sponsorKey).copy(packet, 65);
  const signed = Buffer.from(packet);
  sign(null, message, privateFixtureKey).copy(signed, 129);
  const finalized = Buffer.from(signed);
  sign(null, message, marketKey).copy(finalized, 1);
  sign(null, message, sponsorKey).copy(finalized, 65);
  const signature = getBase58Decoder().decode(finalized.subarray(1, 65));
  const inputAtoms = BigInt(isBuy ? 1_000_000 : 9_000_000);
  const outputAtoms = BigInt(isBuy ? 20_000_000 : 2_000_000);
  const available = max || create && isBuy ? inputAtoms : inputAtoms + BigInt(extraFunds);
  const rent = create ? isBuy ? 1_559_560 : 1_488_440 : 0;
  const reportedRent = create ? 1_488_440 : 0;
  const fee = 15_000;
  const tradeRequest = { ...request, inputMint: input.mint, outputMint: output.mint, inputAtoms: String(inputAtoms) };
  const wire = { signers: [market, sponsor, wallet], feePayer: market, recentBlockhash: blockhash };
  const raw = {
    router: "jupiterz", requestId: "sponsored-fixture-" + nonce, quoteId: "quote-" + nonce, maker: market,
    expireAt: String(Math.floor(clock / 1000) + 20), transaction: packet.toString("base64"), taker: wallet,
    swapMode: "ExactIn", inAmount: String(inputAtoms), outAmount: String(outputAtoms),
    otherAmountThreshold: String(outputAtoms * BigInt(999) / BigInt(1000)), slippageBps: 10, priceImpact: 0,
    inputMint: input.mint, outputMint: output.mint, feeMint: usdc, feeBps: 119, gasless: true,
    signatureFeeLamports: fee, signatureFeePayer: market, prioritizationFeeLamports: 0,
    rentFeeLamports: reportedRent, rentFeePayer: create ? sponsor : null,
  };
  const result = await respond(raw).order(tradeRequest, clock, wire);
  assert.equal(result.kind, "transaction");
  const account = (address: string, lamports = 0, absent?: true) => ({
    address, lamports: String(lamports), programOwner: system, nonBalanceDataHash: "0".repeat(64), ...(absent ? { absent } : {}),
  });
  const tokenState = (key: string, mint: typeof input, authority: string, atoms: bigint) => {
    const extended = mint.program === tokenPrograms[1];
    const bytes = Buffer.alloc(extended ? 179 : 165);
    bytes.set(getAddressEncoder().encode(mint.mint), 0);
    bytes.set(getAddressEncoder().encode(address(authority)), 32);
    bytes.writeBigUInt64LE(atoms, 64);
    bytes[108] = 1;
    if (extended) Buffer.from([2, 7, 0, 0, 0, 27, 0, 0, 0, 15, 0, 1, 0, 0]).copy(bytes, 165);
    return { address: key, lamports: String(extended ? 1_559_560 : 1_488_440), programOwner: mint.program,
      token: { mint: mint.mint, authority, atoms: String(atoms) }, tokenData: bytes.toString("base64"),
      nonBalanceDataHash: createHash("sha256").update(bytes.subarray(0, 64)).update(bytes.subarray(72)).digest("hex") };
  };
  const preOutput = create ? BigInt(0) : BigInt(500);
  const before = [account(market, 2_000_000), account(sponsor, 2_000_000), account(wallet, takerSol),
    tokenState(source, input, wallet, available),
    create ? account(destination, 0, true) : tokenState(destination, output, wallet, preOutput),
    tokenState(marketInput, input, market, BigInt(0)), tokenState(marketOutput, output, market, outputAtoms),
    ...accounts.slice(7).map(key => account(key))];
  const after = [account(market, 2_000_000 - fee), account(sponsor, 2_000_000 - rent), account(wallet, takerSol),
    tokenState(source, input, wallet, available - inputAtoms), tokenState(destination, output, wallet, preOutput + outputAtoms),
    tokenState(marketInput, input, market, inputAtoms), tokenState(marketOutput, output, market, BigInt(0)), ...before.slice(7)];
  const transfer = (from: string, to: string, authority: string, mint: typeof input, atoms: bigint) => {
    const checked = mint.program === tokenPrograms[1];
    const data = Buffer.alloc(checked ? 10 : 9);
    data[0] = checked ? 12 : 3;
    data.writeBigUInt64LE(atoms, 1);
    if (checked) data[9] = mint.decimals;
    return { program: mint.program, accounts: checked ? [from, mint.mint, to, authority] : [from, to, authority], dataHex: data.toString("hex") };
  };
  const createData = Buffer.alloc(52);
  createData.writeBigUInt64LE(BigInt(rent), 4);
  createData.writeBigUInt64LE(BigInt(isBuy ? 179 : 165), 12);
  createData.set(getAddressEncoder().encode(address(output.program)), 20);
  const inner = [
    ...(create ? [
      { program: system, accounts: [sponsor, destination], dataHex: createData.toString("hex") },
      ...(isBuy ? [{ program: output.program, accounts: [destination], dataHex: "16" }] : []),
      { program: output.program, accounts: [destination, output.mint],
        dataHex: "12" + Buffer.from(getAddressEncoder().encode(wallet)).toString("hex") },
    ] : []),
    transfer(source, marketInput, wallet, input, inputAtoms),
    transfer(marketOutput, destination, market, output, outputAtoms),
  ].map(instruction => ({ parent: 0, instruction }));
  const evidence: FixtureEconomics = {
    wire,
    investment: {
      userId, associatedWallets: [wallet], assetId: "fixture-stock", direction,
      sizing: max ? { kind: "max" } : isBuy ? { kind: "exact" } : { kind: "quantity", quantity: "0.1125" },
      assetMint: { cluster: "mainnet", mint: stock.mint, decimals: stock.decimals,
        tokenProgram: stock.program, multiplier: 1.25, scaled: true, validUntil: clock + 11_000,
        clock: { unixTimestamp: BigInt(Math.floor(clock / 1000)), slot: BigInt(200), observedAt: clock, validUntil: clock + 30_000 } },
      mintSecurity: { defaultFrozen: false, paused: false, activeTransferHook: false, accountExtensions: [7, 15, 27] },
      balance: { network: "mainnet", wallet, account: source, mint: input.mint, atoms: String(available), observedAt: clock, expiresAt: clock + 9000 },
      quoteUntil: clock + 5000, approvalUntil: clock + 4000,
      policy: { version: "fixture-1", maximumSlippageBps: 50, maximumPriceImpactBps: 100,
        maximumTradingCostBps: 120, maximumNetworkLamports: "15000", maximumRentLamports: "2000000" },
      rent: create ? { effectiveLamports: String(rent), tokenAccountSize: isBuy ? 179 : 165 } : null,
    },
    lifetime: { network: "mainnet", blockhash, blockHeight: "120", lastValidBlockHeight: "121", observedAt: clock, expiresAt: clock + 7000 },
    plan: { router: "jupiterz", messageCommitment,
      accounts: result.inspection.accounts, topLevel: [{ program: swapProgram,
        accounts: ix.accountIndices.map(index => accounts[index]), dataHex: data.toString("hex") }], inner,
      inputAccount: source, outputAccount: destination, transfers: [
        { from: source, to: marketInput, mint: input.mint, atoms: String(inputAtoms) },
        { from: marketOutput, to: destination, mint: output.mint, atoms: String(outputAtoms) },
      ], platformFee: null, feeBps: 119, benchmarkOutputAtoms: String(outputAtoms),
      enforcedMinimumOutputAtoms: raw.otherAmountThreshold, maximumOutputAtoms: String(outputAtoms), maxFeeLamports: "15000",
    },
    mints: new Map([input, output].map(mint => [mint.mint, { address: mint.mint, initialized: true, programOwner: mint.program }])),
    simulation: { network: "mainnet", messageCommitment, observedAt: clock, succeeded: true, before, after, inner,
      signatureFeeLamports: String(fee), priorityFeeLamports: "0" },
    valuations: new Map([usdc, stock.mint].map(mint => [mint, { mint, network: "mainnet", observedAt: clock,
      expiresAt: clock + 10_000, microdollarNumerator: "1", atomDenominator: "10" }])),
    dailyUsage: { userId, utcDay: new Date(clock).toISOString().slice(0, 10), microdollars: "0" },
  };
  const owner = { userId, wallet };
  const preparation = { request: tradeRequest, result, evidence };
  const finalEvidence: Extract<ReconciliationEvidence, { kind: "transaction" }> = {
    kind: "transaction", network: "mainnet", finality: "finalized", signature, slot: "333", wire,
    signedTransaction: finalized.toString("base64"), outcome: { kind: "success", effects: evidence.simulation }, blockTimeMs: clock,
  };
  return { owner, preparation, signature, finalEvidence, signedTransaction: signed.toString("base64"), raw, wire };
}

test("reads all four order contracts and checks exact V0 request and partial wire slots", async () => {
  for (const router of ["metis", "jupiterz", "dflow", "okx"]) {
    const { raw, wire, messageCommitment } = fixture(router === "jupiterz");
    const adapter = createOfflineJupiterAdapter(async ({ path, method, headers }) => {
      const uri = new URL(path, "https://fixture.invalid");
      assert.equal(method, "GET");
      assert.equal(uri.pathname, "/swap/v2/order");
      assert.deepEqual(Object.fromEntries(uri.searchParams), {
        inputMint: usdc, outputMint, amount: "1000000", taker: wallet, swapMode: "ExactIn",
        maxSupportedTransactionVersion: "0",
      });
      assert.equal(headers["x-api-key"], "synthetic-fixture-key");
      return { status: 200, body: { ...raw, router,
        ...(router === "jupiterz" ? { maker, quoteId: "rfq", expireAt: new Date(now + 5000).toISOString(),
          lastValidBlockHeight: undefined } : {}) } };
    });
    const result = await adapter.order(request, now, wire);
    assert.equal(result.kind, "transaction");
    assert.equal(result.order.router, router);
    assert.equal(result.inspection.messageCommitment, messageCommitment);
    assert.deepEqual(result.inspection.occupiedSignatureSlots, router === "jupiterz" ? [false, false] : [false]);
    assert.equal(result.order.eligibleForExecution, false);
  }
});

test("distinguishes quote-only, unavailable, expired, malformed, timeout and rate-limited orders", async () => {
  const { raw, wire, packet } = fixture();
  assert.equal((await respond({ ...raw, transaction: null, taker: null }).order({ ...request, taker: null }, now)).kind,
    "quote-only");
  assert.equal((await respond({ ...raw, transaction: "", errorCode: 2 }).order(request, now)).kind, "unavailable");
  assert.equal((await respond({ ...raw, expireAt: new Date(now).toISOString() }).order(request, now, wire)).kind, "expired");
  assert.equal((await respond({}, 429).order(request, now)).kind, "rate-limited");
  assert.equal((await respond({}, 400).order(request, now)).kind, "provider-failure");
  const timeout = createOfflineJupiterAdapter(async () => { throw new DOMException("fixture timeout", "TimeoutError"); });
  assert.equal((await timeout.order(request, now)).kind, "timeout");
  const v1 = Buffer.from(packet);
  v1[65] = 0x81;
  for (const fields of [
    { transaction: undefined }, { transaction: null }, { transactionVersion: 1 }, { transaction: v1.toString("base64") },
    { inAmount: "1000001" }, { outAmount: "01" }, { outAmount: "18446744073709551616" },
    { outputMint: usdc }, { taker: maker }, { requestId: " " }, { slippageBps: 51 },
    { otherAmountThreshold: "198" }, { priceImpact: -1.01 }, { feeMint: maker }, { signatureFeeLamports: -1 },
    { referralAccount: maker }, { router: "unreviewed" }, { expireAt: "tomorrow" },
  ]) assert.equal((await respond({ ...raw, ...fields }).order(request, now, wire)).kind, "malformed-response", JSON.stringify(fields));
});

test("binds a synthesized order, wire and verified effects to an expiring offline intent", async () => {
  const data = fixture();
  const result = await readFixture(data);
  assert.equal(result.kind, "transaction");
  const prepared = await prepareOfflineJupiterIntent({
    id: "intent", userId: "fixture-user", wallet, network: "mainnet", request, result, evidence: data.evidence, now,
  });
  assert.equal(prepared.intent.status, "prepared");
  assert.equal(prepared.intent.userId, "fixture-user");
  assert.equal(prepared.intent.providerRequestId, data.raw.requestId);
  assert.equal(prepared.intent.messageCommitment, data.messageCommitment);
  assert.equal(prepared.intent.blockhash, blockhash);
  assert.equal(prepared.intent.expiresAt, now + 1000);
  assert.equal(prepared.intent.lastValidBlockHeight, "121");
  assert.equal(prepared.intent.minimumOutputAtoms, "199");
  assert.equal(prepared.exposureMicrodollars, "1027580");
  assert.equal(prepared.eligibleForExecution, false);
});

test("fails closed for unexpected economics, sponsorship, partial signers and stale or mismatched evidence", async () => {
  const data = fixture();
  const { evidence } = data;
  const result = await readFixture(data);
  assert.equal(result.kind, "transaction");
  const input = { id: "intent", userId: "fixture-user", wallet, network: "mainnet" as const, request, result, evidence, now };
  const modifyAccount = (index: number, patch: Partial<FixtureEconomics["simulation"]["after"][number]>) => ({
    ...evidence.simulation, after: evidence.simulation.after.map((account, i) => i === index ? { ...account, ...patch } : account),
  });
  for (const [patch, error] of [
    [{ simulation: modifyAccount(0, { lamports: "4799" }) }, /unexpected-sol-debit/],
    [{ simulation: modifyAccount(1, { nonBalanceDataHash: "1".repeat(64) }) }, /unexpected-account-change/],
    [{ simulation: modifyAccount(2, { token: { authority: maker, mint: outputMint, atoms: "200" } }) }, /unexpected-token-authority/],
    [{ simulation: modifyAccount(2, { token: { authority: wallet, mint: outputMint, atoms: "198" } }) }, /unexpected-token-movement/],
    [{ simulation: { ...evidence.simulation, signatureFeeLamports: "6000" } }, /unexpected-fees/],
    [{ simulation: { ...evidence.simulation, inner: [] } }, /unexpected-instruction-effect/],
    [{ simulation: { ...evidence.simulation, messageCommitment: "wrong" } }, /evidence-message-mismatch/],
    [{ plan: { ...evidence.plan, topLevel: [{ ...evidence.plan.topLevel[0], program: maker }] } }, /unexpected-instruction-effect/],
    [{ plan: { ...evidence.plan, router: "okx" as const } }, /unverified-router/],
    [{ lifetime: { ...evidence.lifetime, blockHeight: "122" } }, /unverified-order-lifetime/],
    [{ valuations: new Map() }, /valuation-unavailable/],
    [{ dailyUsage: { ...evidence.dailyUsage, userId: "another-user" } }, /daily-usage-owner-mismatch/],
  ] as const) await assert.rejects(prepareOfflineJupiterIntent({ ...input, evidence: { ...evidence, ...patch } }), error);
  const unknownCpi = evidence.simulation.inner.map(({ parent, instruction }) => ({
    parent, instruction: { ...instruction, dataHex: "09" },
  }));
  await assert.rejects(prepareOfflineJupiterIntent({ ...input, evidence: {
    ...evidence, plan: { ...evidence.plan, inner: unknownCpi }, simulation: { ...evidence.simulation, inner: unknownCpi },
  } }), /unsupported-cpi-effect/);
  await assert.rejects(prepareOfflineJupiterIntent({ ...input, now: now + 1000 }), /unverified-order-lifetime/);
  await assert.rejects(prepareOfflineJupiterIntent({ ...input, wallet: maker }), /unexpected-intent-identity/);
  const sponsored = await respond({ ...data.raw, prioritizationFeePayer: maker }).order(request, now, data.wire);
  assert.equal(sponsored.kind, "transaction");
  await assert.rejects(prepareOfflineJupiterIntent({ ...input, result: sponsored }), /unexpected-sponsorship/);
  const partialFixture = fixture(true);
  const partial = await readFixture(partialFixture);
  assert.equal(partial.kind, "transaction");
  await assert.rejects(prepareOfflineJupiterIntent({ ...input, result: partial, evidence: partialFixture.evidence }),
    /unapproved-additional-signer/);
});

test("enforces exact USD caps with conservative rounding and refreshed independent valuations", () => {
  const bound = { mint: usdc, network: "mainnet" as const, observedAt: now, expiresAt: now + 2000,
    microdollarNumerator: "5", atomDenominator: "4" };
  const base = { input: { mint: usdc, atoms: "800000000" }, outputUpperBound: { mint: usdc, atoms: "700000000" },
    fees: [], now, independentlyVerified: new Map([[usdc, bound]]),
    dailyUsage: { utcDay: "2026-12-02", microdollars: "4000000000" } };
  assert.equal(checkFinancialLimits(base), "1000000000");
  assert.throws(() => checkFinancialLimits({ ...base, input: { ...base.input, atoms: "800000001" } }), /transaction-limit/);
  assert.throws(() => checkFinancialLimits({ ...base, dailyUsage: { ...base.dailyUsage, microdollars: "4000000001" } }), /daily-limit/);
  assert.throws(() => checkFinancialLimits({ ...base, outputUpperBound: { mint: usdc, atoms: "800000001" } }), /transaction-limit/);
  assert.throws(() => checkFinancialLimits({ ...base, now: now + 2000 }), /valuation-unavailable/);
  assert.throws(() => checkFinancialLimits({ ...base, dailyUsage: { ...base.dailyUsage, utcDay: "2026-12-01" } }), /daily-usage/);
});

test("custom slippage is explicit and cannot exceed the independent maximum", async () => {
  const { raw, wire } = fixture();
  let calls = 0;
  const adapter = createOfflineJupiterAdapter(async http => {
    calls++;
    const params = new URL(http.path, "https://fixture.invalid").searchParams;
    assert.equal(params.get("slippageBps"), "30");
    assert.equal(params.has("excludeRouters"), false);
    return { status: 200, body: { ...raw, slippageBps: 30, otherAmountThreshold: "200" } };
  });
  assert.equal((await adapter.order({ ...request, customSlippageBps: 30 }, now, wire)).kind, "transaction");
  await assert.rejects(adapter.order({ ...request, customSlippageBps: 51 }, now, wire), /invalid-integer/);
  assert.equal(calls, 1);
});

test("fixture deadline aborts an unresponsive transport without retry", async () => {
  let calls = 0;
  let signal: AbortSignal | undefined;
  const adapter = createOfflineJupiterAdapter(http => {
    calls++;
    signal = http.signal;
    return new Promise(() => {});
  }, 5);
  assert.equal((await adapter.order(request, now)).kind, "timeout");
  assert.equal(signal?.aborted, true);
  assert.equal(calls, 1);
});

test("prepares fully sponsored fixture buys and sells with exact raw sizing and checked transfers", async () => {
  for (const scenario of [
    { direction: "buy", create: true }, { direction: "buy", takerSol: 10 }, { direction: "sell" },
    { direction: "sell", max: true, create: true }, { direction: "sell", max: true, takerSol: 50 },
  ] as const) {
    const { owner, preparation } = await investmentFixture(scenario);
    const checked = await prepareOfflineJupiterIntent({ ...owner, ...preparation, id: "review", network: "mainnet", now });
    assert.equal(checked.eligibleForExecution, false);
    assert.equal(checked.terms?.direction, scenario.direction);
    assert.equal(checked.terms?.inputAtoms, preparation.request.inputAtoms);
    assert.equal(checked.terms?.expectedOutputAtoms, preparation.result.order.outputAtoms);
    assert.equal(checked.terms?.costs.userPayableAdditionalLamports, "0");
    assert.equal(checked.terms?.costs.reportedTradingFeeAtoms, null);
    assert.equal(checked.terms?.costs.effectiveRentLamports, "create" in scenario ? (scenario.direction === "buy" ? "1559560" : "1488440") : "0");
    assert.equal(checked.intent.expiresAt, now + 4000);
  }
});

test("rejects unsupported sponsorship, account state, economics, and independent stale evidence", async () => {
  const { owner, preparation, raw, wire } = await investmentFixture({ create: true });
  const args = { ...owner, ...preparation, id: "review", network: "mainnet" as const, now };
  const investment = preparation.evidence.investment!;
  for (const [patch, error] of [
    [{ associatedWallets: [maker] }, /unverified-investment-identity/],
    [{ balance: { ...investment.balance, network: "devnet" as const } }, /unverified-investment-balance/],
    [{ balance: { ...investment.balance, expiresAt: now } }, /expired-investment-evidence/],
    [{ quoteUntil: now }, /expired-investment-evidence/],
    [{ approvalUntil: now }, /expired-investment-evidence/],
    [{ assetMint: { ...investment.assetMint, validUntil: now } }, /expired-investment-evidence/],
    [{ mintSecurity: { ...investment.mintSecurity, paused: true } }, /unsupported-mint-transfer-state/],
    [{ mintSecurity: { ...investment.mintSecurity, activeTransferHook: true } }, /unsupported-mint-transfer-state/],
    [{ policy: { ...investment.policy, maximumTradingCostBps: 118 } }, /investment-cost-or-policy/],
    [{ policy: { ...investment.policy, maximumSlippageBps: 49 } }, /investment-cost-or-policy/],
    [{ policy: { ...investment.policy, maximumPriceImpactBps: 99 } }, /investment-cost-or-policy/],
    [{ policy: { ...investment.policy, maximumNetworkLamports: "14999" } }, /investment-cost-or-policy/],
    [{ policy: { ...investment.policy, maximumRentLamports: "1500000" } }, /investment-cost-or-policy/],
    [{ rent: { ...investment.rent!, effectiveLamports: "1559559" } }, /investment-cost-or-policy/],
  ] as const) {
    await assert.rejects(prepareOfflineJupiterIntent({ ...args, evidence: { ...args.evidence,
      investment: { ...investment, ...patch } as typeof investment } }), error);
  }
  for (const [patch, error] of [
    [{ rentFeePayer: wallet }, /unsupported-sponsored-signer-or-payer/],
    [{ signatureFeePayer: wire.signers[1] }, /unsupported-sponsored-signer-or-payer/],
    [{ signatureFeeLamports: undefined }, /invalid-amount/],
    [{ prioritizationFeeLamports: undefined }, /unsupported-sponsored-signer-or-payer/],
    [{ rentFeeLamports: undefined }, /invalid-amount/],
  ] as const) {
    const result = await respond({ ...raw, ...patch }).order(preparation.request, now, wire);
    assert.equal(result.kind, "transaction");
    await assert.rejects(prepareOfflineJupiterIntent({ ...args, result }), error);
  }
  const patchState = (index: number, patch: Partial<FixtureEconomics["simulation"]["after"][number]>) =>
    args.evidence.simulation.after.map((state, i) => i === index ? { ...state, ...patch } : state);
  const simulated = args.evidence.simulation;
  await assert.rejects(prepareOfflineJupiterIntent({ ...args, evidence: { ...args.evidence,
    simulation: { ...simulated, after: patchState(2, { lamports: "1" }) } } }), /unexpected-sol-debit/);
  await assert.rejects(prepareOfflineJupiterIntent({ ...args, evidence: { ...args.evidence,
    simulation: { ...simulated, after: patchState(3, { tokenData: "AA==" }) } } }), /unexpected-token-owner-or-mint/);
  const cpi = simulated.inner.map(({ parent, instruction }, index) => ({ parent,
    instruction: { ...instruction, dataHex: index === 0 ? "09" : instruction.dataHex } }));
  await assert.rejects(prepareOfflineJupiterIntent({ ...args, evidence: { ...args.evidence,
    plan: { ...args.evidence.plan, inner: cpi }, simulation: { ...simulated, inner: cpi } } }), /unsupported-ata-creation-cpi/);
  await assert.rejects(prepareOfflineJupiterIntent({ ...args, now: now + 7000 }), /unverified-order-lifetime/);
});

const socket = process.env.DEBRO_TEST_POSTGRES_SOCKET;
test("disposable PostgreSQL transaction journal", {
  skip: socket ? false : "Run bash scripts/check-transaction-postgres.sh for the isolated PostgreSQL suite",
}, async t => {
  // No connection strings, inherited PG client settings, or network sockets.
  assert.match(socket!, /^\/tmp\/debro-tx-pg\.[a-zA-Z0-9]{8}$/u);
  const connect = () => postgres({ host: socket, port: 5432, database: "postgres", user: "debro_fixture", password: "",
    ssl: false, max: 12, onnotice() {} });
  const sql = connect();
  t.after(() => sql.end());
  const migration = await sql.reserve();
  try {
    for (const filename of ["0001_transaction_journal.sql", "0002_offline_investment_lifecycle.sql", "0003_mainnet_readiness.sql", "0004_canary_investment_lifecycle.sql", "0005_general_canary_execution.sql", "0006_replace_unsubmitted_continuations.sql", "0008_canary_consent_provenance.sql"]) {
      await migration.unsafe(await readFile(new URL("../db/migrations/" + filename, import.meta.url), "utf8"));
    }
  } finally {
    migration.release();
  }

  await t.test("enrolled canary review and recovery round-trip across instances with no hold", async () => {
    const appId = "synthetic-canary";
    await assert.rejects(openCanaryStorage(sql, appId), /unverified-canary-database/);
    await sql`INSERT INTO debro_transactions.canary_environment VALUES ('gecko-mainnet', ${walletNetworks.mainnet.genesis}, ${appId})`;
    let time = now;
    const storage = await openCanaryStorage(sql, appId, () => time);
    const data = await investmentFixture();
    const evidence = { environment: "gecko-mainnet", network: "mainnet", userId: "owner", sessionId: "test-session",
      wallet, expiresAt: now + 1000 };
    const order = { direction: "buy", assetId: "aaplx", inputAtoms: data.raw.inAmount, outputAtoms: data.raw.outAmount,
      minimumOutputAtoms: data.raw.otherAmountThreshold, policy: "gecko-mainnet-draft-1", eligibleForExecution: false, providerRequestId: data.raw.requestId, evidence,
      transaction: data.raw.transaction, expiresAt: now + 1000, inspection: {} } as unknown as CanaryOrder;
    const [review, retry] = await Promise.all([storage.saveReview(order, "same-order"), storage.saveReview(order, "same-order")]);
    assert.deepEqual(review, retry);
    assert.equal(review.terms.eligibleForExecution, false);
    assert.equal(JSON.stringify(review).includes(data.raw.requestId), false);
    const connection = connect();
    try {
      const restarted = await openCanaryStorage(connection, appId, () => time);
      assert.deepEqual(await restarted.getReview(evidence, review.operationId), review);
      assert.deepEqual(await restarted.getReviewByRequest(evidence, "same-order"), review);
      await assert.rejects(restarted.getReview({ ...evidence, sessionId: "other" }, review.operationId), /unavailable-canary-review/);
      await assert.rejects(restarted.saveReview({ ...order, outputAtoms: "1" }, "same-order"), /review_idempotency_conflict/);
      const target = { wallet, originalTransaction: data.raw.transaction, submittedSlots: [null, null, null],
        firstSlot: "100", lastSlot: "200" };
      const checkpoint = await restarted.recoveryProgress(review.operationId, target);
      const writes = await Promise.all([storage, restarted].map(instance => instance.checkpointRecovery(review.operationId,
        target, checkpoint.revision, { ...checkpoint.progress, attempts: 1, retryAt: now + 2000 })));
      assert.deepEqual(writes.toSorted(), [false, true]);
      assert.equal((await storage.recoveryProgress(review.operationId, target)).progress.attempts, 1);
      await assert.rejects(storage.recoveryProgress(review.operationId, { ...target, lastSlot: "201" }), /recovery-target-conflict/);
      assert.equal(await restarted.heldAtoms({ environment: "gecko-mainnet", network: "mainnet",
        account: source, observedAt: now }), "0");
      const [counts] = await sql`SELECT count(*)::int AS intents FROM debro_transactions.intents`;
      assert.equal(counts.intents, 0);
      time += 1000;
      await assert.rejects(restarted.getReview(evidence, review.operationId), /review_expired/);
      await assert.rejects(restarted.getReviewByRequest(evidence, "same-order"), /review_expired/);
    } finally {
      await connection.end();
    }
  });

  await t.test("canary approval and claim survive process restart, enforce campaign limits, and persist correlation before settlement", async subtest => {
    const appId = "synthetic-canary";
    const storage = await openCanaryStorage(sql, appId, () => now);
    const data = await investmentFixture({ nonce: 250 });
    const original = decodeV0Transaction(data.raw.transaction);
    const twoSigners = [original.signers[0], original.signers[2]];
    const message = Buffer.from(getCompiledTransactionMessageEncoder().encode({
      version: 0, header: { numSignerAccounts: 2, numReadonlySignerAccounts: 1, numReadonlyNonSignerAccounts: 0 },
      staticAccounts: twoSigners, lifetimeToken: original.message.lifetimeToken, instructions: [],
    }));
    const packet = Buffer.concat([Buffer.of(2), Buffer.alloc(128), message]);
    const signed = Buffer.from(packet);
    sign(null, message, privateFixtureKey).copy(signed, 65);
    const final = Buffer.from(signed);
    sign(null, message, fixtureKey(21)).copy(final, 1);
    const signature = getBase58Decoder().decode(final.subarray(1, 65));
    const slots = await validateWalletSignature(packet, signed, wallet);
    const wire = await inspectV0Transaction(final.toString("base64"), {
      feePayer: twoSigners[0], signers: twoSigners, recentBlockhash: original.message.lifetimeToken,
    });
    const meta = { err: null, fee: 10000, innerInstructions: [], preBalances: [20000, 0], postBalances: [10000, 0],
      preTokenBalances: [], postTokenBalances: [] };
    const balance = { environment: "gecko-mainnet", network: "mainnet", userId: "canary-owner", sessionId: "isolated-session",
      wallet, observedAt: now, expiresAt: now + 1000, usdc: { account: source, atoms: "10000000" } } as unknown as CanaryOrder["evidence"];
    const order = {
      evidence: balance, direction: "buy", assetId: "aaplx", spendAccount: source, inputAtoms: "10000000",
      outputAtoms: "1000", minimumOutputAtoms: "1000", policy: canaryPolicy.version, profile: liveCanaryProfile,
      terms: { inputAtoms: "10000000", expectedOutputAtoms: "1000", minimumOutputAtoms: "1000", direction: "buy", assetMint: outputMint,
        network: "mainnet" },
      providerRequestId: "live-profile-fixture", transaction: packet.toString("base64"), expiresAt: now + 1000,
      inspection: { messageCommitment: createHash("sha256").update(message).digest("hex"), blockhashSlot: "400",
        simulation: { status: "verified", effects: {
          balanceEffectCommitment: balanceEffectCommitment(readFinalizedBalanceEffects(meta, wire)),
          cpiCommitment: cpiCommitment(meta.innerInstructions), feeLamports: "10000",
        } },
        providerLastValidBlockHeight: null },
    } as unknown as CanaryOrder;
    const review = await storage.saveReview(order, "new-order");
    assert.equal(JSON.stringify(review).includes(order.providerRequestId), false);
    await assert.rejects(storage.reserveApproved(balance, review.operationId, "wrong", balance, now + 1000), /changed-canary-review/);
    const reserve = () => storage.reserveApproved(balance, review.operationId, review.commitment, balance, now + 1000);
    assert.deepEqual((await Promise.all([reserve(), reserve()])).map(row => row.status), ["prepared", "prepared"]);
    const account = { environment: "gecko-mainnet", network: "mainnet", account: source, observedAt: now } as const;
    assert.equal(await storage.heldAtoms(account), "10000000");
    const another = await storage.saveReview({ ...order, providerRequestId: "conflicting-order" }, "conflicting-order");
    await assert.rejects(storage.reserveApproved(balance, another.operationId, another.commitment, balance, now + 1000), /canary-campaign-limit/);
    await storage.startSigning(balance, review.operationId, review.commitment);
    const claims = await Promise.allSettled([
      storage.claimSubmission(balance, review.operationId, review.commitment, slots),
      storage.claimSubmission(balance, review.operationId, review.commitment, slots),
    ]);
    assert.equal(claims.filter(claim => claim.status === "fulfilled").length, 1);
    const restartedConnection = connect();
    subtest.after(() => restartedConnection.end());
    const restarted = await openCanaryStorage(restartedConnection, appId, () => now + 5000);
    const pending = await restarted.operation(balance, review.operationId);
    assert.equal(pending.status, "pending");
    assert.equal(pending.signature, null);
    assert.deepEqual(pending.signer_slots, slots);
    const unrelated = await investmentFixture({ nonce: 251 });
    assert.equal(unrelated.finalEvidence.kind, "transaction");
    const wrong = unrelated.finalEvidence.signedTransaction;
    const wrongSignature = unrelated.signature;
    await restarted.recordOutcome(review.operationId, pending.attempt_id!, { kind: "ambiguous", reason: "response", signature: wrongSignature });
    const reported = await restarted.operation(balance, review.operationId);
    assert.equal(reported.signature, null);
    assert.equal(reported.provider_signature, wrongSignature);
    // Emulate a pending row written by the prior deployment.
    await sql`UPDATE debro_transactions.intents SET signature = ${wrongSignature} WHERE id = ${review.operationId}`;
    assert.equal(await restarted.heldAtoms(account), "10000000");
    const status = { slot: BigInt(420), confirmationStatus: "finalized", err: null };
    const send = <T,>(value: T) => ({ send: async () => value });
    let reportedLookups = 0;
    let historyPages = 0;
    const rpc = {
      getGenesisHash: () => send(walletNetworks.mainnet.genesis),
      getSignaturesForAddress: () => { historyPages++; return send([{ ...status, signature }]); },
      getSignatureStatuses: () => send({ value: [status] }),
      getTransaction: (id: string, options: { encoding: string }) => {
        if (id === wrongSignature) reportedLookups++;
        else assert.equal(id, signature);
        const encoded = id === wrongSignature ? wrong : final.toString("base64");
        const signatures = decodeV0Transaction(encoded).slots.map(slot => getBase58Decoder().decode(slot));
        return send({ version: BigInt(0), slot: status.slot, meta, transaction: options.encoding === "base64" ?
          [encoded, "base64"] : { signatures } });
      },
    } as unknown as Parameters<typeof createCanaryInvestment>[3];
    const config = { wallet, capabilities: {} } as Parameters<typeof createCanaryInvestment>[0];
    const reader = { authorize: async () => balance } as unknown as Parameters<typeof createCanaryInvestment>[1];
    const first = createCanaryInvestment(config, reader, storage, rpc);
    assert.deepEqual(await first.reconcile("fixture", wallet, review.operationId), { status: "pending" });
    assert.equal(await restarted.heldAtoms(account), "10000000");
    const resumed = createCanaryInvestment(config, reader, restarted, rpc);
    await Promise.all([resumed.reconcile("fixture", wallet, review.operationId), resumed.reconcile("fixture", wallet, review.operationId)]);
    const settled = await restarted.operation(balance, review.operationId);
    assert.equal(settled.status, "finalized");
    assert.equal(settled.signature, signature);
    assert.equal(settled.provider_signature, wrongSignature);
    assert.equal(reportedLookups, 2);
    assert.equal(historyPages, 1);
    await restarted.recordOutcome(review.operationId, pending.attempt_id!, { kind: "ambiguous", reason: "response", signature });
    assert.deepEqual(await resumed.reconcile("fixture", wallet, review.operationId), { status: "finalized" });
    const afterDuplicate = await restarted.operation(balance, review.operationId);
    assert.equal(afterDuplicate.provider_signature, wrongSignature);
    assert.equal(afterDuplicate.signature, signature);
    assert.equal(await restarted.latestFinalizedSlot(wallet), BigInt(420));
    assert.equal(await restarted.heldAtoms({ ...account, observedAt: now + 6000 }), "0");
  });

  let clock = now;
  const repository = new TransactionRepository(sql, () => clock);
  let nonce = 0;
  const next = async (ownerWallet = wallet, highExposure = false) => {
    const data = fixture(false, ++nonce, ownerWallet);
    const tradeRequest = { ...request, taker: ownerWallet };
    const result = await respond(data.raw).order(tradeRequest, clock, data.wire);
    assert.equal(result.kind, "transaction");
    const refresh = (mint: string, bound: UsdUpperBound) =>
      [mint, { ...bound, observedAt: clock, expiresAt: clock + 10_000,
        ...(highExposure && mint === usdc ? { microdollarNumerator: "99800" } : {}) }] as const;
    const evidence = { ...data.evidence,
      lifetime: { ...data.evidence.lifetime, observedAt: clock, expiresAt: clock + 10_000 },
      simulation: { ...data.evidence.simulation, observedAt: clock },
      valuations: new Map([...data.evidence.valuations].map(([mint, bound]) => refresh(mint, bound))),
    };
    return { data, preparation: { request: tradeRequest, result, evidence } };
  };
  const owner = { userId: "owner", wallet };
  const setup = async (userId: string) => {
    const scope = { userId, wallet };
    const { preparation, data } = await next();
    const { intent } = await repository.reserve(scope, "unique", preparation);
    const approval: FixtureApproval = { ...scope, intentId: intent.id, chain: "solana:mainnet",
      providerRequestId: intent.providerRequestId, messageCommitment: intent.messageCommitment };
    const packet = Buffer.from(data.packet);
    const sig = sign(null, data.messageBytes, privateFixtureKey);
    sig.copy(packet, 1);
    return { repository, owner: scope, preparation, intentId: intent.id, approval, data,
      signature: getBase58Decoder().decode(sig), signedTransaction: packet.toString("base64") };
  };

  await t.test("atomic reservations and idempotency are user scoped across wallets", async () => {
    const one = await next();
    const repeated = await Promise.all(Array.from({ length: 6 }, () => repository.reserve(owner, "same", one.preparation)));
    const id = repeated[0].intent.id;
    assert.ok(repeated.every(row => row.intent.id === id));
    const changed = await next();
    await assert.rejects(repository.reserve(owner, "same", changed.preparation), /idempotency-conflict/);
    await assert.rejects(repository.get({ ...owner, userId: "someone-else" }, id), /transaction-unavailable/);
    await assert.rejects(repository.get({ ...owner, wallet: maker }, id), /transaction-unavailable/);
    const heavy = await Promise.all(Array.from({ length: 7 }, (_, i) => next(i % 2 ? key(25) : wallet, true)));
    const admitted = await Promise.allSettled(heavy.map(({ preparation }, i) => repository.reserve(
      { ...owner, wallet: preparation.request.taker! }, "heavy-" + i, preparation,
    )));
    assert.equal(admitted.filter(result => result.status === "fulfilled").length, 5);
    assert.ok(admitted.filter(result => result.status === "rejected").every(result => /daily-limit/.test(result.reason.message)));
    const over = await next(wallet, true);
    const rate = over.preparation.evidence.valuations.get(usdc)!;
    const unjustified = new Map(over.preparation.evidence.valuations);
    unjustified.set(usdc, { ...rate, microdollarNumerator: "100001" });
    await assert.rejects(repository.reserve({ ...owner, userId: "new-owner" }, "exceeds-transaction-cap", {
      ...over.preparation, evidence: { ...over.preparation.evidence, valuations: unjustified },
    }), /transaction-limit-exceeded/);
    const charged = await sql`SELECT sum(exposure_microdollars)::text AS used, count(distinct wallet)::int AS wallets
      FROM debro_transactions.intents WHERE user_id = ${owner.userId}`;
    assert.ok(BigInt(charged[0].used) <= BigInt(5_000_000_000));
    assert.equal(charged[0].wallets, 2);
  });

  await t.test("mocked Privy through PostgreSQL, one durable claim and independent finality", async () => {
    const input = await setup("workflow");
    let calls = 0;
    const adapter = createOfflineJupiterAdapter(async http => {
      calls++;
      const row = await repository.get(input.owner, input.intentId);
      assert.equal(row.intent.status, "pending");
      assert.ok(row.attemptId);
      assert.equal(row.signature, input.signature);
      assert.equal(http.path, "/swap/v2/execute");
      assert.equal(http.method, "POST");
      assert.deepEqual(JSON.parse(http.body!), { signedTransaction: input.signedTransaction,
        requestId: input.approval.providerRequestId, lastValidBlockHeight: "121" });
      return { status: 200, body: { status: "Success", code: 0, signature: input.signature, slot: "332",
        totalInputAmount: "1000000", totalOutputAmount: "200", inputAmountResult: "999000", outputAmountResult: "200" } };
    });
    await assert.rejects(adapter.executeFixture(input), /invalid-transaction-transition/);
    await assert.rejects(adapter.executeFixture({ ...input, repository: undefined as unknown as TransactionRepository }),
      /missing-transaction-repository/);
    const chain = "solana:mainnet" as const;
    const feature = "solana:signTransaction" as const;
    const signed = await signPersistedFixture({ ...input, verifiedAssociatedAddresses: [wallet], selectedAddress: wallet,
      wallet: { address: wallet, standardWallet: {
        version: "1.0.0", name: "Synthetic wallet", icon: "data:image/svg+xml;base64,AA==",
        chains: [chain], accounts: [{ address: wallet, publicKey: new Uint8Array(32), chains: [chain], features: [feature] }],
        features: { [feature]: { version: "1.0.0", supportedTransactionVersions: [0], signTransaction: async () => [] } },
      }, async signTransaction({ transaction }) {
        assert.equal(Buffer.from(transaction).toString("base64"), input.preparation.result.order.transaction);
        return { signedTransaction: Buffer.from(input.signedTransaction, "base64") };
      } },
    });
    assert.equal(signed, input.signedTransaction);
    await assert.rejects(adapter.executeFixture({ ...input, owner: { ...input.owner, userId: "intruder" } }), /transaction-unavailable/);
    await assert.rejects(adapter.executeFixture({ ...input, approval: { ...input.approval, providerRequestId: "wrong" } }), /approval/);
    await assert.rejects(adapter.executeFixture({ ...input, signedTransaction: input.preparation.result.order.transaction }),
      /signature/);
    await assert.rejects(adapter.executeFixture({ ...input, preparation: { ...input.preparation,
      evidence: { ...input.preparation.evidence, lifetime: { ...input.preparation.evidence.lifetime, blockHeight: "122" } },
    } }), /unverified-order-lifetime/);
    assert.equal(calls, 0);
    const claims = await Promise.allSettled([adapter.executeFixture(input), adapter.executeFixture(input)]);
    assert.equal(calls, 1);
    assert.equal(claims.filter(claim => claim.status === "fulfilled").length, 1);
    const afterExecute = await repository.get(input.owner, input.intentId);
    assert.equal(afterExecute.providerOutcome?.kind, "reported-success");
    assert.equal(afterExecute.intent.status, "pending");
    assert.equal(afterExecute.reservation, "held");

    const confirmed: Extract<ReconciliationEvidence, { kind: "transaction" }> = {
      kind: "transaction", network: "mainnet", finality: "confirmed", signature: input.signature, slot: "332",
      signedTransaction: signed, wire: input.data.wire, blockTimeMs: clock,
      outcome: { kind: "success", effects: input.data.evidence.simulation },
    };
    await assert.rejects(repository.reconcile(input.owner, input.intentId, async () => ({
      ...confirmed, signedTransaction: input.data.raw.transaction,
    })), /reconciliation-message-mismatch/);
    assert.equal((await repository.reconcile(input.owner, input.intentId, async () => confirmed)).reconciliation?.kind, "confirmed");
    await assert.rejects(repository.reconcile(input.owner, input.intentId, async () => ({
      ...confirmed, finality: "finalized", outcome: { ...confirmed.outcome, effects: { ...confirmed.outcome.effects, inner: [] } },
    })), /reconciliation-effects-mismatch/);
    assert.equal((await repository.get(input.owner, input.intentId)).reconciliation?.kind, "confirmed");
    const finalized = await repository.reconcile(input.owner, input.intentId, async () => ({ ...confirmed, finality: "finalized" }));
    assert.equal(finalized.intent.status, "finalized");
    assert.equal(finalized.reservation, "settled");
  });

  await t.test("crash before dispatch, crash after dispatch, definitive failure and rollover", async () => {
    clock = Date.parse("2026-12-02T23:59:55Z");
    const heldOwner = { userId: "rollover", wallet };
    const inputs = await Promise.all(Array.from({ length: 5 }, () => next(wallet, true)));
    const held = await Promise.all(inputs.map(({ preparation }, i) => repository.reserve(heldOwner, "hold-" + i, preparation)));
    const pendingPreparation = inputs[0].preparation;
    const pendingIntent = held[0].intent;
    const approval: FixtureApproval = { ...heldOwner, intentId: pendingIntent.id, chain: "solana:mainnet",
      providerRequestId: pendingIntent.providerRequestId, messageCommitment: pendingIntent.messageCommitment };
    const packet = Buffer.from(inputs[0].data.packet);
    sign(null, inputs[0].data.messageBytes, privateFixtureKey).copy(packet, 1);
    await repository.beginSigning(heldOwner, pendingIntent.id, approval, pendingPreparation);
    await repository.claimSubmission(heldOwner, pendingIntent.id, approval, pendingPreparation, packet.toString("base64"));
    clock += 7000;
    const later = await next(wallet, true);
    await assert.rejects(repository.reserve(heldOwner, "later", later.preparation), /daily-limit/);
    await assert.rejects(repository.expireUnclaimed(heldOwner, pendingIntent.id), /transaction-unavailable/);
    assert.equal((await repository.get(heldOwner, pendingIntent.id)).reservation, "held");
    await repository.expireUnclaimed(heldOwner, held[1].intent.id);
    // Evidence also expires at the UTC boundary, so the unclaimed transition proves non-submission.
    assert.equal((await repository.reserve(heldOwner, "later", later.preparation)).reservation, "held");

    const before = await setup("before-dispatch");
    await repository.beginSigning(before.owner, before.intentId, before.approval, before.preparation);
    await repository.claimSubmission(before.owner, before.intentId, before.approval, before.preparation, before.signedTransaction);
    const restarted = new TransactionRepository(sql, () => clock);
    let requests = 0;
    const retry = createOfflineJupiterAdapter(async () => { requests++; throw new Error("unexpected"); });
    await assert.rejects(retry.executeFixture({ ...before, repository: restarted }), /invalid-transaction-transition/);
    const missing = await restarted.reconcile(before.owner, before.intentId, async () => ({ kind: "missing" }));
    assert.equal(missing.reservation, "held");
    await assert.rejects(restarted.expireUnclaimed(before.owner, before.intentId));
    await assert.rejects(restarted.reconcile(before.owner, before.intentId, async () => ({
      kind: "proven-absent", completeFinalizedHistory: true, network: "mainnet", signature: before.signature,
      messageCommitment: before.approval.messageCommitment, blockhash, finalizedBlockHeight: "122",
    })), /incomplete-absence-proof/);
    assert.equal(requests, 0);

    const after = await setup("after-dispatch");
    await repository.beginSigning(after.owner, after.intentId, after.approval, after.preparation);
    const timeout = createOfflineJupiterAdapter(async () => {
      requests++;
      assert.equal((await restarted.get(after.owner, after.intentId)).signature, after.signature);
      throw new DOMException("result lost after dispatch", "TimeoutError");
    });
    assert.deepEqual(await timeout.executeFixture(after), { kind: "ambiguous", reason: "timeout" });
    assert.equal((await restarted.get(after.owner, after.intentId)).reservation, "held");
    await assert.rejects(timeout.executeFixture(after), /invalid-transaction-transition/);
    assert.equal(requests, 1);

    const lost = await setup("lost-provider-receipt");
    await repository.beginSigning(lost.owner, lost.intentId, lost.approval, lost.preparation);
    const workerConnection = connect();
    const worker = new TransactionRepository(workerConnection, () => clock);
    try {
      const losingWorker = createOfflineJupiterAdapter(async () => {
        await workerConnection.end();
        return { status: 200, body: { status: "Success", code: 0, signature: lost.signature, slot: "334",
          totalInputAmount: "1000000", totalOutputAmount: "200", inputAmountResult: "999000", outputAmountResult: "200" } };
      });
      await assert.rejects(losingWorker.executeFixture({ ...lost, repository: worker }), /CONNECTION_ENDED/);
    } finally {
      await workerConnection.end();
    }
    const recovered = await restarted.get(lost.owner, lost.intentId);
    assert.equal(recovered.intent.status, "pending");
    assert.equal(recovered.providerOutcome, null);
    assert.equal(recovered.signature, lost.signature);
    await assert.rejects(retry.executeFixture(lost), /invalid-transaction-transition/);

    const failedEffects = { ...after.data.evidence.simulation, inner: [],
      after: after.data.evidence.simulation.before.map((account, i) => i ? account : { ...account, lamports: "4800" }),
    };
    const failed = await restarted.reconcile(after.owner, after.intentId, async () => ({
      kind: "transaction", finality: "finalized", network: "mainnet", signature: after.signature, slot: "333",
      signedTransaction: after.signedTransaction, wire: after.data.wire, blockTimeMs: clock,
      outcome: { kind: "failure", effects: failedEffects },
    }));
    assert.equal(failed.intent.status, "failed");
    assert.equal(failed.reservation, "settled");

    clock += 10_001;
    const proven = await restarted.reconcile(before.owner, before.intentId, async () => ({
      kind: "proven-absent", completeFinalizedHistory: true, network: "mainnet", signature: before.signature,
      messageCommitment: before.approval.messageCommitment, blockhash, finalizedBlockHeight: "122",
    }));
    assert.equal(proven.intent.status, "expired");
    assert.equal(proven.reservation, "released");
  });
  await t.test("investment confirmation atomically binds exact review, account exposure and identity", async () => {
    clock = now;
    for (const direction of ["buy", "sell"] as const) {
      const [one, two] = await Promise.all([
        investmentFixture({ direction, nonce: ++nonce, clock }),
        investmentFixture({ direction, nonce: ++nonce, clock, userId: "wallet-alias" }),
      ]);
      const review = await repository.prepareReview(one.owner, one.preparation);
      const mint = one.preparation.evidence.investment!.assetMint;
      const display = validatedInvestmentDisplay(review, mint, clock);
      assert.equal(display.additionalFees, "0");
      assert.equal(display.orderPrice, direction === "buy" ? "4" : "17.777777777778");
      assert.equal(display.totalSettlement, direction === "buy" ? "1" : "2");
      assert.throws(() => validatedInvestmentDisplay(review, { ...mint, multiplier: 2 }, clock), /investment-review-mint-changed/);
      assert.throws(() => validatedInvestmentDisplay(review, mint, review.expiresAt), /investment-review-unavailable/);
      const accept = { operationId: review.terms.operationId, commitment: review.commitment };
      await assert.rejects(repository.reserve(one.owner, "bypass", one.preparation), /investment-approval-required/);
      for (const change of [
        { ...one.preparation, result: { ...one.preparation.result, order: { ...one.preparation.result.order,
          outputAtoms: "99" } } },
        { ...one.preparation, result: { ...one.preparation.result, order: { ...one.preparation.result.order,
          minimumOutputAtoms: "2" } } },
        { ...one.preparation, result: { ...one.preparation.result, order: { ...one.preparation.result.order,
          fees: { ...one.preparation.result.order.fees, bps: 120 } } } },
        { ...one.preparation, evidence: { ...one.preparation.evidence, investment: {
          ...one.preparation.evidence.investment!, assetMint: { ...one.preparation.evidence.investment!.assetMint, multiplier: 1.5 },
        } } },
        { ...one.preparation, evidence: { ...one.preparation.evidence, investment: {
          ...one.preparation.evidence.investment!, policy: { ...one.preparation.evidence.investment!.policy, version: "another" },
        } } },
        (await investmentFixture({ direction, nonce: ++nonce, clock })).preparation,
      ]) await assert.rejects(repository.confirmInvestment(one.owner, "changed", change, accept));
      await assert.rejects(repository.confirmInvestment(two.owner, "wrong-user", one.preparation, accept), /identity/);
      await assert.rejects(repository.confirmInvestment({ ...one.owner, wallet: maker }, "wrong-wallet", one.preparation, accept), /identity/);
      const key = "investment-" + direction;
      const rows = await Promise.all(Array.from({ length: 4 }, () =>
        repository.confirmInvestment(one.owner, key, one.preparation, accept)));
      assert.ok(rows.every(row => row.intent.id === review.terms.operationId && row.reservation === "held"));
      assert.equal(rows[0].approval?.approvedAt, clock);
      assert.equal(rows[0].approval?.commitment, review.commitment);
      await assert.rejects(repository.confirmInvestment(two.owner, key, two.preparation, accept), /changed-investment-review/);
      await assert.rejects(repository.confirmInvestment(one.owner, key, two.preparation, accept), /idempotency-conflict/);
      const alternate = await repository.prepareReview(two.owner, two.preparation);
      await assert.rejects(repository.confirmInvestment(two.owner, key, two.preparation, {
        operationId: alternate.terms.operationId, commitment: alternate.commitment,
      }), /insufficient-unreserved-input/);
      const reused = await investmentFixture({ direction, nonce: ++nonce, clock, extraFunds: 10_000_000 });
      const requestReuse = { ...reused.preparation, result: { ...reused.preparation.result,
        order: { ...reused.preparation.result.order, requestId: one.raw.requestId } } };
      const duplicate = await repository.prepareReview(reused.owner, requestReuse);
      await assert.rejects(repository.confirmInvestment(reused.owner, key + "-different", requestReuse, {
        operationId: duplicate.terms.operationId, commitment: duplicate.commitment,
      }), { code: "23505" });
      const [count] = await sql`SELECT count(*)::int AS count FROM debro_transactions.intents
        WHERE spend_account = ${one.preparation.evidence.investment!.balance.account} AND approval IS NOT NULL`;
      assert.equal(count.count, 1);
      clock += 4000;
      const expired = { ...one.owner, intentId: rows[0].intent.id, chain: "solana:mainnet" as const,
        providerRequestId: rows[0].intent.providerRequestId, messageCommitment: rows[0].intent.messageCommitment,
        reviewCommitment: review.commitment };
      await assert.rejects(repository.beginSigning(one.owner, expired.intentId, expired, one.preparation), /expired/);
      assert.equal((await repository.expireUnclaimed(one.owner, expired.intentId)).reservation, "released");
      const competing = await Promise.all(["spender-a", "spender-b"].map(userId =>
        investmentFixture({ direction, nonce: ++nonce, userId, clock, extraFunds: 500 })));
      const competingReviews = await Promise.all(competing.map(({ owner, preparation }) => repository.prepareReview(owner, preparation)));
      const holds = await Promise.allSettled(competing.map(({ owner, preparation }, index) =>
        repository.confirmInvestment(owner, "concurrent-" + direction, preparation, {
          operationId: competingReviews[index].terms.operationId, commitment: competingReviews[index].commitment,
        })));
      assert.equal(holds.filter(result => result.status === "fulfilled").length, 1);
      const rejected = holds.find(result => result.status === "rejected");
      assert.match(rejected?.reason?.message ?? "", /insufficient-unreserved-input/);
      clock += 4000;
      await Promise.all(holds.map((result, index) => result.status === "fulfilled"
        ? repository.expireUnclaimed(competing[index].owner, result.value.intent.id) : undefined));

    }
  });

  async function managedSetup(options: Parameters<typeof investmentFixture>[0] = {}) {
    const data = await investmentFixture({ clock, nonce: ++nonce, ...options });
    const { owner, preparation } = data;
    const review = await repository.prepareReview(owner, preparation);
    const row = await repository.confirmInvestment(owner, "managed-" + nonce, preparation, {
      operationId: review.terms.operationId, commitment: review.commitment,
    });
    const approval = { ...owner, intentId: row.intent.id, chain: "solana:mainnet" as const,
      providerRequestId: row.intent.providerRequestId, messageCommitment: row.intent.messageCommitment,
      reviewCommitment: row.approval!.commitment };
    await repository.beginSigning(owner, row.intent.id, approval, preparation);
    return { ...data, repository, intentId: row.intent.id, approval };
  }

  await t.test("managed attempt persists before dispatch and binds a later independent first signature", async () => {
    clock = now + 20_000;
    const input = await managedSetup({ create: true, presigned: true });
    const changedSlot = Buffer.from(input.signedTransaction, "base64");
    changedSlot.fill(0, 65, 129);
    const invalidTaker = Buffer.from(input.signedTransaction, "base64");
    invalidTaker[129] ^= 0xff;
    const changedMessage = await investmentFixture({ clock, nonce: ++nonce, presigned: true });
    await assert.rejects(repository.claimSubmission(input.owner, input.intentId, input.approval, input.preparation,
      changedSlot.toString("base64")), /changed-signature-slot/);
    await assert.rejects(repository.claimSubmission(input.owner, input.intentId, input.approval, input.preparation,
      invalidTaker.toString("base64")), /invalid-transaction-signature/);
    await assert.rejects(repository.claimSubmission(input.owner, input.intentId, input.approval, input.preparation,
      changedMessage.signedTransaction), /changed-transaction-message/);
    const wrongSignature = getBase58Decoder().decode(Buffer.alloc(64, 7));
    let calls = 0;
    const adapter = createOfflineJupiterAdapter(async () => {
      calls++;
      const pending = await repository.get(input.owner, input.intentId);
      assert.equal(pending.intent.status, "pending");
      assert.equal(pending.signature, null);
      assert.ok(pending.attemptId);
      return { status: 200, body: { status: "Success", code: 0, signature: wrongSignature, slot: "333",
        totalInputAmount: input.raw.inAmount, totalOutputAmount: input.raw.outAmount,
        inputAmountResult: input.raw.inAmount, outputAmountResult: input.raw.outAmount } };
    });
    const dispatches = await Promise.allSettled([adapter.executeFixture(input), adapter.executeFixture(input)]);
    assert.equal(calls, 1);
    assert.equal(dispatches.filter(result => result.status === "fulfilled").length, 1);
    const restarted = new TransactionRepository(sql, () => clock);
    let record = await restarted.get(input.owner, input.intentId);
    assert.equal(record.providerOutcome?.kind, "reported-success");
    assert.equal(record.reservation, "held");
    assert.equal(record.signature, null);
    await assert.rejects(adapter.executeFixture({ ...input, repository: restarted }), /invalid-transaction-transition/);
    assert.equal(calls, 1);
    await assert.rejects(restarted.reconcile(input.owner, input.intentId, async () => ({
      ...input.finalEvidence, signature: wrongSignature,
    })), /reconciliation-message-mismatch/);
    await assert.rejects(restarted.reconcile(input.owner, input.intentId, async () => ({
      ...input.finalEvidence, signedTransaction: input.signedTransaction,
    })), /reconciliation-message-mismatch/);
    await assert.rejects(restarted.reconcile(input.owner, input.intentId, async () => ({
      ...input.finalEvidence, outcome: { ...input.finalEvidence.outcome,
        effects: { ...input.finalEvidence.outcome.effects, inner: [] } },
    })), /reconciliation-effects-mismatch/);
    record = await restarted.reconcile(input.owner, input.intentId, async target => {
      assert.equal(target.signature, null);
      assert.equal(target.providerSignature, wrongSignature);
      assert.equal(target.providerRequestId, input.raw.requestId);
      return { ...input.finalEvidence, finality: "confirmed" };
    });
    assert.equal(record.reservation, "held");
    assert.equal(record.signature, null);
    const settled = await restarted.reconcile(input.owner, input.intentId, async () => input.finalEvidence);
    assert.equal(settled.intent.status, "finalized");
    assert.equal(settled.signature, input.signature);
    assert.equal(settled.reservation, "settled");
    assert.deepEqual(await restarted.reconcile(input.owner, input.intentId, async () => {
      throw new Error("terminal record should already be available");
    }), settled);
    const stale = await investmentFixture({ nonce: ++nonce, clock });
    const review = await restarted.prepareReview(stale.owner, stale.preparation);
    await assert.rejects(restarted.confirmInvestment(stale.owner, "post-settlement", stale.preparation, {
      operationId: review.terms.operationId, commitment: review.commitment,
    }), /insufficient-unreserved-input/);
  });

  await t.test("managed timeout, missing signature and provider errors keep funds held through expiry", async () => {
    clock = now + 40_000;
    const input = await managedSetup({ direction: "sell", max: true });
    // A malformed body may hide a landed operation. Even at expiry, an
    // unknown slot-zero ID cannot satisfy the existing absence proof.
    const outcome = await createOfflineJupiterAdapter(async () => ({
      status: 200, body: { status: "Success", code: 0 },
    })).executeFixture(input);
    assert.deepEqual(outcome, { kind: "ambiguous", reason: "response" });
    clock += 7000;
    await assert.rejects(repository.expireUnclaimed(input.owner, input.intentId), /transaction-unavailable/);
    assert.equal((await repository.reconcile(input.owner, input.intentId, async () => ({ kind: "missing" }))).reservation, "held");
    await assert.rejects(repository.reconcile(input.owner, input.intentId, async () => ({
      kind: "proven-absent", network: "mainnet", completeFinalizedHistory: true,
      signature: input.signature, messageCommitment: input.approval.messageCommitment, blockhash, finalizedBlockHeight: "122",
    })), /incomplete-absence-proof/);
    const effect = input.preparation.evidence.simulation;
    const failed = await repository.reconcile(input.owner, input.intentId, async () => ({
      ...input.finalEvidence, outcome: { kind: "failure", effects: { ...effect, inner: [],
        after: effect.before.map((state, index) => index === 0 ? { ...state, lamports: "1985000" } : state),
      } },
    }));
    assert.equal(failed.signature, input.signature);
    assert.equal(failed.intent.status, "failed");
    assert.equal(failed.reservation, "settled"); // Preserve daily-exposure accounting.
  });


  await t.test("explicit rejection, throttling and ambiguous receipts cannot release a managed input", async () => {
    const cases = [
      { send: async () => ({ status: 400, body: { status: "Failed", code: -1002 } }), kind: "rejected" },
      { send: async () => ({ status: 429, body: {} }), kind: "ambiguous", reason: "rate-limited" },
      { send: async () => { throw new DOMException("lost fixture receipt", "TimeoutError"); }, kind: "ambiguous", reason: "timeout" },
      { send: async () => { throw new Error("fixture connection lost"); }, kind: "ambiguous", reason: "transport" },
    ];
    for (const scenario of cases) {
      clock += 10_000;
      const input = await managedSetup({ direction: "buy" });
      const outcome = await createOfflineJupiterAdapter(scenario.send).executeFixture(input);
      assert.equal(outcome.kind, scenario.kind);
      if (outcome.kind === "ambiguous") assert.equal(outcome.reason, scenario.reason);
      const record = await repository.get(input.owner, input.intentId);
      assert.equal(record.intent.status, "pending");
      assert.equal(record.reservation, "held");
      assert.equal(record.signature, null);
      const effects = input.preparation.evidence.simulation;
      await repository.reconcile(input.owner, input.intentId, async () => ({
        ...input.finalEvidence, outcome: { kind: "failure", effects: { ...effects, inner: [], after:
          effects.before.map((state, i) => i === 0 ? { ...state, lamports: "1985000" } : state) } },
      }));
    }
  });

});

test("bounded finalized recovery discovers an independently verified candidate with unknown slot zero", async () => {
  const data = await investmentFixture({ create: true });
  assert.equal(data.finalEvidence.kind, "transaction");
  const final = data.finalEvidence.signedTransaction;
  const submitted = Buffer.from(data.signedTransaction, "base64");
  const target = { wallet, originalTransaction: data.raw.transaction,
    submittedSlots: [null, null, getBase58Decoder().decode(submitted.subarray(129, 193))], firstSlot: "200", lastSlot: "400" };
  const candidate = { signature: data.signature, slot: BigInt(333), confirmationStatus: "finalized" };
  const returned = { slot: BigInt(333), transaction: [final, "base64"], version: 0, meta: { err: null } };
  const send = <T,>(value: T) => ({ send: async () => value });
  const rpc = {
    getGenesisHash: () => send(walletNetworks.mainnet.genesis),
    getSignaturesForAddress: (_address: string, options: { limit: number; before?: string }) => {
      assert.equal(options.limit, 8);
      return send(options.before === undefined ? [candidate] : []);
    },
    getTransaction: () => send(returned),
    getSignatureStatuses: () => send({ value: [{ ...candidate, err: null }] }),
  } as unknown as Parameters<typeof discoverManagedOrder>[0];
  const found = await discoverManagedOrder(rpc, target, initialRecoveryProgress, now);
  assert.deepEqual(found.candidate, { signature: data.signature, slot: "333", economics: "unverified" });
  assert.equal(found.status, "scanned");
  const absent = await discoverManagedOrder(rpc, target, { ...initialRecoveryProgress, before: data.signature }, now);
  assert.equal(absent.status, "scanned");
  assert.equal(absent.candidate, null);
  assert.equal("provenAbsent" in absent, false);
  const priorCandidate = { signature: getBase58Decoder().decode(Buffer.alloc(64, 32)), slot: "334", economics: "unverified" as const };
  assert.equal((await discoverManagedOrder(rpc, target, { ...initialRecoveryProgress, candidate: priorCandidate }, now)).status, "conflict");
  assert.equal((await discoverManagedOrder(rpc, { ...target, submittedSlots: [null, null, priorCandidate.signature] },
    initialRecoveryProgress, now)).status, "conflict");
  const missing = { ...rpc, getTransaction: () => send(null) } as unknown as typeof rpc;
  const retry = await discoverManagedOrder(missing, target, initialRecoveryProgress, now);
  assert.equal(retry.before, null);
  assert.equal(retry.attempts, 1);
  assert.ok(retry.retryAt > now);
  const throttled = { ...rpc, getSignaturesForAddress: () => ({ send: async () => { throw new Error("429"); } }) } as unknown as typeof rpc;
  assert.equal((await discoverManagedOrder(throttled, target, { ...retry, attempts: 5 }, retry.retryAt)).status, "incident");
  const wrongCluster = { ...rpc, getGenesisHash: () => send(walletNetworks.devnet.genesis) } as unknown as typeof rpc;
  assert.equal((await discoverManagedOrder(wrongCluster, target, initialRecoveryProgress, now)).candidate, null);
  const wire = await inspectV0Transaction(final, data.wire);
  const meta = {
    fee: 15000, err: null, innerInstructions: [],
    preBalances: wire.accounts.map((_account, index) => index === 0 ? 30000 : 0),
    postBalances: wire.accounts.map((_account, index) => index === 0 ? 15000 : 0),
    preTokenBalances: [], postTokenBalances: [],
  };
  const effects = readFinalizedBalanceEffects(meta, wire);
  assert.equal(effects.changes[0].lamports, "-15000");
  assert.equal(effects.historicalAccountState, "unavailable");
  assert.equal(effects.eligibleForSettlement, false);
  const matchedRpc = { ...rpc, getTransaction: () => send({ ...returned, meta }) } as unknown as typeof rpc;
  const matched = await discoverManagedOrder(matchedRpc, { ...target, balanceEffectCommitment: balanceEffectCommitment(effects) },
    initialRecoveryProgress, now);
  assert.equal(matched.candidate?.economics, "matched-balances");
  assert.equal((await discoverManagedOrder(matchedRpc, { ...target, balanceEffectCommitment: "0".repeat(64) },
    initialRecoveryProgress, now)).status, "conflict");
  assert.throws(() => readFinalizedBalanceEffects({ ...meta, postTokenBalances: undefined }, wire), /incomplete-finalized-effects/);
});

test("history pagination advances only through complete pages and stops at the pass budget", async () => {
  const data = await investmentFixture({ create: true });
  const target = { wallet, originalTransaction: data.raw.transaction, firstSlot: "200", lastSlot: "210",
    submittedSlots: [null, null, getBase58Decoder().decode(Buffer.from(data.signedTransaction, "base64").subarray(129, 193))] };
  // A first page newer than the window still requires continued pagination.
  const entries = Array.from({ length: 8 }, (_, i) => ({
    slot: BigInt(300 - i), confirmationStatus: "finalized", signature: getBase58Decoder().decode(Buffer.alloc(64, 40 + i)),
  }));
  const cursors: Array<string | undefined> = [];
  const send = <T,>(value: T) => ({ send: async () => value });
  const rpc = {
    getGenesisHash: () => send(walletNetworks.mainnet.genesis),
    getSignaturesForAddress: (_: string, query: { before?: string; limit: number }) => {
      cursors.push(query.before);
      assert.equal(query.limit, 8);
      return send(query.before ? [] : entries);
    },
    getTransaction: () => assert.fail("Out-of-window transaction lookup"),
  } as unknown as Parameters<typeof discoverManagedOrder>[0];
  const first = await discoverManagedOrder(rpc, target, initialRecoveryProgress, now);
  assert.equal(first.before, entries.at(-1)?.signature);
  assert.equal(first.status, "searching");
  assert.equal((await discoverManagedOrder(rpc, target, first, now)).status, "scanned");
  assert.deepEqual(cursors, [undefined, entries.at(-1)?.signature]);
  assert.equal((await discoverManagedOrder(rpc, target, { ...first, pages: 64 }, now)).status, "incident");
});

test("finalized RPC evidence verifies exact indexed effects and CPI commitments separately from Jupiter", async t => {
  const data = await investmentFixture({ create: true });
  assert.equal(data.finalEvidence.kind, "transaction");
  const final = data.finalEvidence.signedTransaction;
  const packet = decodeV0Transaction(final);
  const signatures = packet.slots.map(slot => getBase58Decoder().decode(slot));
  const slots = await validateWalletSignature(Buffer.from(data.raw.transaction, "base64"),
    Buffer.from(data.signedTransaction, "base64"), wallet);
  const wire = await inspectV0Transaction(final, data.wire);
  const simulation = data.preparation.evidence.simulation;
  const tokens = (accounts: typeof simulation.before) => accounts.flatMap((account, index) =>
    account.token ? [{ accountIndex: index, mint: account.token.mint, owner: account.token.authority,
      programId: account.programOwner, uiTokenAmount: { amount: account.token.atoms, decimals: 8 } }] : []);
  const meta = {
    fee: 15000, err: null, innerInstructions: [{ index: 0, instructions: [{ programId: "fixture", parsed: { type: "transfer" } }] }],
    preBalances: simulation.before.map(account => BigInt(account.lamports)),
    postBalances: simulation.after.map(account => BigInt(account.lamports)),
    preTokenBalances: tokens(simulation.before), postTokenBalances: tokens(simulation.after),
  };
  const target = { wallet, originalTransaction: data.raw.transaction, submittedSlots: slots,
    firstSlot: "200", lastSlot: "500", messageCommitment: wire.messageCommitment,
    balanceEffectCommitment: balanceEffectCommitment(readFinalizedBalanceEffects(meta, wire)),
    cpiCommitment: cpiCommitment(meta.innerInstructions) };
  const send = <T,>(value: T) => ({ send: async () => value });
  const rpcWith = (changes: object = {}, genesis: string = walletNetworks.mainnet.genesis) => ({
    getGenesisHash: () => send(genesis),
    getSignatureStatuses: () => send({ value: [{ slot: BigInt(400), confirmationStatus: "finalized", err: null }] }),
    getTransaction: (_: string, options: { encoding: string; commitment: string; maxSupportedTransactionVersion: number }) => {
      assert.equal(options.commitment, "finalized");
      assert.equal(options.maxSupportedTransactionVersion, 0);
      return send({ version: BigInt(0), slot: BigInt(400), meta: { ...meta, ...changes },
        transaction: options.encoding === "base64" ? [final, "base64"] : { signatures } });
    },
  }) as unknown as Parameters<typeof reconcileManagedOrder>[0];
  assert.deepEqual(await reconcileManagedOrder(rpcWith(), target, data.signature),
    { kind: "finalized-success", signature: data.signature, slot: "400" });
  for (const patch of [{ fee: 1 }, { postTokenBalances: undefined }, { innerInstructions: [] }, { err: "fixture-failure" }]) {
    await assert.rejects(reconcileManagedOrder(rpcWith(patch), target, data.signature));
  }
  await assert.rejects(reconcileManagedOrder(rpcWith({}, walletNetworks.devnet.genesis), target, data.signature), /Wrong cluster/);

  await t.test("a temporarily unavailable report is retried before history fallback", async () => {
    const rpc = rpcWith();
    const unavailable = { ...rpc, getTransaction: () => ({ send: async () => null }) } as unknown as typeof rpc;
    const first = await advanceManagedRecovery(unavailable, target, target, initialRecoveryProgress, data.signature, null, now);
    assert.equal(first.finalized, null);
    const report = first.progress.reported;
    assert.equal(report?.status, "unavailable");
    assert.equal(report.attempts, 1);
    assert.equal(first.progress.problem, "finality-pending");
    assert.equal((await advanceManagedRecovery(rpc, target, target, first.progress, data.signature, null, now)).progress, first.progress);
    const resumed = await advanceManagedRecovery(rpc, target, target, first.progress, data.signature, null, report.retryAt);
    assert.equal(resumed.finalized?.signature, data.signature);
  });

  await t.test("missing and persistently unavailable reports use bounded history for three signers", async () => {
    const rpc = rpcWith();
    const wrong = getBase58Decoder().decode(Buffer.alloc(64, 86));
    let historyPages = 0;
    const history = {
      ...rpc,
      getSignaturesForAddress: () => {
        historyPages++;
        return { send: async () => [{ signature: data.signature, slot: BigInt(400), confirmationStatus: "finalized" }] };
      },
      getTransaction: (...args: Parameters<typeof rpc.getTransaction>) =>
        args[0] === wrong ? { send: async () => null } : rpc.getTransaction(...args),
    } as unknown as typeof rpc;
    let progress = initialRecoveryProgress;
    let time = now;
    for (let attempts = 1; attempts <= 3; attempts++) {
      const step = await advanceManagedRecovery(history, target, target, progress, wrong, null, time);
      assert.equal(step.finalized, null);
      progress = step.progress;
      assert.equal(progress.reported?.status, "unavailable");
      assert.equal(progress.reported.attempts, attempts);
      time = progress.reported.retryAt;
      assert.equal(historyPages, attempts === 3 ? 1 : 0);
    }
    assert.equal(progress.status, "scanned");
    assert.equal(progress.candidate?.signature, data.signature);
    assert.equal((await advanceManagedRecovery(history, target, target, progress, wrong, null, time)).finalized?.signature, data.signature);
    const missing = await advanceManagedRecovery(history, target, target, initialRecoveryProgress, null, null, now);
    assert.equal(missing.progress.candidate?.signature, data.signature);
    const previouslyUnrelated = { ...initialRecoveryProgress, reported: {
      signature: data.signature, status: "unrelated" as const, slot: "400", reason: "unrelated-finalized-message",
    } };
    const contradictory = await advanceManagedRecovery(history, target, target, previouslyUnrelated, data.signature, null, now);
    assert.equal(contradictory.progress.reported, previouslyUnrelated.reported);
    assert.equal(contradictory.progress.conflict?.reason, "contradictory-reported-signature");
    assert.equal(contradictory.finalized, null);
  });

  await t.test("an empty scan can discover later finality within the same cumulative page budget", async () => {
    const rpc = rpcWith();
    const cursors: (string | undefined)[] = [];
    let landed = false;
    const history = { ...rpc, getSignaturesForAddress: (_: string, opts: { before?: string }) => {
      cursors.push(opts.before);
      return send(landed ? [{ signature: data.signature, slot: BigInt(400), confirmationStatus: "finalized" }] : []);
    } } as unknown as typeof rpc;
    const first = await advanceManagedRecovery(history, target, target, initialRecoveryProgress, null, null, now);
    assert.equal(first.progress.status, "scanned");
    assert.equal(first.progress.pages, 1);
    assert.equal(first.progress.candidate, null);
    assert.ok(first.progress.retryAt > now);
    landed = true;
    const saved = JSON.parse(JSON.stringify(first.progress)) as typeof first.progress;
    const coolingDown = await advanceManagedRecovery(history, target, target, saved, null, null, now);
    assert.equal(coolingDown.progress, saved);
    const rescanned = await advanceManagedRecovery(history, target, target, saved, null, null, saved.retryAt);
    assert.deepEqual(cursors, [undefined, undefined]);
    assert.equal(rescanned.progress.pages, 2);
    assert.equal(rescanned.progress.candidate?.signature, data.signature);
    const settled = await advanceManagedRecovery(history, target, target, rescanned.progress, null, null, saved.retryAt);
    assert.equal(settled.finalized?.signature, data.signature);
    const exhausted = await advanceManagedRecovery(history, target, target, { ...saved, pages: 64 }, null, null, saved.retryAt);
    assert.equal(exhausted.progress.status, "incident");
    assert.equal(exhausted.finalized, null);
    assert.equal(cursors.length, 2);
  });

  await t.test("direct evidence survives pagination and a conflicting history slot holds settlement", async () => {
    const rpc = rpcWith();
    const cursor = getBase58Decoder().decode(Buffer.alloc(64, 99));
    const progress = { ...initialRecoveryProgress, before: cursor, pages: 1 };
    const emptyPage = { ...rpc, getSignaturesForAddress: () => send([]) } as unknown as typeof rpc;
    const step = await advanceManagedRecovery(emptyPage, target, target, progress, data.signature, null, now);
    assert.equal(step.finalized, null);
    assert.deepEqual(step.progress.candidate, { signature: data.signature, slot: "400", economics: "matched-balances" });
    assert.equal(step.progress.status, "scanned");
    const resumed = await advanceManagedRecovery(rpc, target, target, structuredClone(step.progress), data.signature, null, now);
    assert.equal(resumed.finalized?.signature, data.signature);
    const differentSlot = { ...rpc,
      getSignaturesForAddress: () => send([{ signature: data.signature, slot: BigInt(401), confirmationStatus: "finalized" }]),
      getSignatureStatuses: () => send({ value: [{ slot: BigInt(401), confirmationStatus: "finalized", err: null }] }),
      getTransaction: () => send({ version: 0, slot: BigInt(401), meta, transaction: [final, "base64"] }),
    } as unknown as typeof rpc;
    const conflict = await discoverManagedOrder(differentSlot, target, { ...step.progress, status: "searching" }, now);
    assert.equal(conflict.status, "conflict");
    assert.equal(conflict.candidate?.slot, "400");
    assert.deepEqual(conflict.conflict, { signature: data.signature, slot: "401", reason: "changed-history-candidate-slot" });
  });

  await t.test("a broken RPC packet cannot establish that a reported signature belongs to an unrelated order", async () => {
    const rpc = rpcWith();
    const packet = decodeV0Transaction(final);
    const changed = Buffer.from(getCompiledTransactionMessageEncoder().encode({ ...packet.message, lifetimeToken: maker }));
    const corrupted = Buffer.concat([Buffer.from(final, "base64").subarray(0, 1 + 64 * signatures.length), changed]);
    const untrustworthy = { ...rpc, getTransaction: (_: string, opts: { encoding: string }) => send({
      version: 0, slot: BigInt(400), meta, transaction: opts.encoding === "base64" ?
        [corrupted.toString("base64"), "base64"] : { signatures },
    }) } as unknown as typeof rpc;
    const step = await advanceManagedRecovery(untrustworthy, target, target, initialRecoveryProgress, data.signature, null, now);
    assert.equal(step.finalized, null);
    assert.equal(step.progress.status, "incident");
    assert.equal(step.progress.problem, "validation-failed");
    assert.equal((await advanceManagedRecovery(rpc, target, target, step.progress, data.signature, null, now + 60_000)).progress, step.progress);
  });

  await t.test("an unavailable RPC retries the known signature without repeating dispatch", async () => {
    const rpc = rpcWith();
    const offline = { ...rpc, getTransaction: () => ({ send: async () => {
      throw new DOMException("private transport detail", "TimeoutError");
    } }) } as unknown as typeof rpc;
    const first = await advanceManagedRecovery(offline, target, target, initialRecoveryProgress, data.signature, data.signature, now);
    assert.equal(first.progress.problem, "rpc-unavailable");
    assert.doesNotMatch(JSON.stringify(first), /private transport detail/u);
    const reported = first.progress.reported;
    assert.ok(reported?.status === "unavailable");
    const result = await advanceManagedRecovery(rpc, target, target, first.progress, data.signature, data.signature, reported.retryAt);
    assert.equal(result.finalized?.signature, data.signature);
  });

  await t.test("unsupported and incomplete responses stop retrying with the hold intact", async () => {
    for (const [meta, problem] of [[{ postTokenBalances: null }, "incomplete-evidence"],
      [{}, "unsupported-response"]] as const) {
      const rpc = rpcWith(meta);
      const originalRead = rpc.getTransaction;
      const response = problem === "incomplete-evidence" ? rpc : {
        ...rpc, getTransaction: (...args: Parameters<typeof originalRead>) => ({
          send: async () => ({ ...(await originalRead(...args).send()), version: "0" }),
        }),
      } as unknown as typeof rpc;
      const result = await advanceManagedRecovery(response, target, target, initialRecoveryProgress, data.signature, data.signature, now);
      assert.equal(result.finalized, null);
      assert.equal(result.progress.status, "incident");
      assert.equal(result.progress.problem, problem);
    }
  });

  await t.test("matching packets with conflicting finalized economics retain durable conflict evidence", async () => {
    const rpc = rpcWith({ innerInstructions: [] });
    const step = await advanceManagedRecovery(rpc, target, target, initialRecoveryProgress, data.signature, null, now);
    assert.equal(step.finalized, null);
    assert.equal(step.progress.status, "conflict");
    assert.deepEqual(step.progress.conflict, { signature: data.signature, slot: "400", reason: "unexpected-finalized-effects" });
    assert.equal((await advanceManagedRecovery(rpcWith(), target, target, step.progress, data.signature, null, now)).finalized, null);
  });
});
