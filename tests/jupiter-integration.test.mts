import assert from "node:assert/strict";
import { createHash, createPrivateKey, createPublicKey, sign } from "node:crypto";
import { test } from "node:test";
import { address, getBase58Decoder, getCompiledTransactionMessageEncoder } from "@solana/kit";
import { checkFinancialLimits } from "../lib/transactions/financial-limits.mts";
import { createOfflineJupiterAdapter, type OfflineJupiterTransport, type OrderRequest } from "../lib/transactions/jupiter-adapter.mts";
import { signApprovedPrivyTransaction } from "../lib/transactions/privy-signing.mts";
import { prepareOfflineJupiterIntent, SOL_FEE_MINT, type FixtureEconomics } from "../lib/transactions/jupiter-economics.mts";

const now = Date.parse("2026-12-02T12:00:00Z");
const usdc = address("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
const system = address("11111111111111111111111111111111");
const token = address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const key = (byte: number) => address(getBase58Decoder().decode(Buffer.alloc(32, byte)));
const swapProgram = key(9); // Deliberately synthetic. No Jupiter or liquidity program is being approved.
const [outputMint, source, destination, poolIn, poolOut, blockhash, maker, feeAccount] =
  [10, 11, 12, 13, 14, 15, 16, 17].map(key);
const privateFixtureKey = createPrivateKey({ key: Buffer.concat([
  Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.alloc(32, 20),
]), format: "der", type: "pkcs8" });
const wallet = address(getBase58Decoder().decode(createPublicKey(privateFixtureKey).export({
  type: "spki", format: "der",
}).subarray(-32)));
const request: OrderRequest = {
  inputMint: usdc, outputMint, inputAtoms: "1000000", taker: wallet, maxSlippageBps: 50, maxPriceImpactBps: 100,
};

function fixture(partial = false) {
  const accounts = [wallet, ...(partial ? [maker] : []), source, destination, poolIn, poolOut, feeAccount, swapProgram, token, ...(!partial ? [maker] : [])];
  const count = partial ? 2 : 1;
  const instructions = [{ programAddressIndex: accounts.indexOf(swapProgram),
    accountIndices: [wallet, source, destination, poolIn, poolOut, feeAccount, token, maker].map(key => accounts.indexOf(key)),
    data: Uint8Array.of(42, 1, 2) }];
  const messageBytes = Buffer.from(getCompiledTransactionMessageEncoder().encode({
    version: 0, header: { numSignerAccounts: count, numReadonlySignerAccounts: count - 1, numReadonlyNonSignerAccounts: partial ? 2 : 3 },
    staticAccounts: accounts, lifetimeToken: blockhash, instructions,
  }));
  const packet = Buffer.concat([Buffer.of(count), Buffer.alloc(count * 64), messageBytes]);
  const messageCommitment = createHash("sha256").update(messageBytes).digest("hex");
  const wire = { feePayer: wallet, signers: accounts.slice(0, count), recentBlockhash: blockhash };
  const raw = {
    router: "metis", requestId: "fixture-1", inputMint: usdc, outputMint, inAmount: "1000000", outAmount: "200",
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
      topLevel: [{ program: swapProgram, accounts: instructions[0].accountIndices.map(index => accounts[index]), dataHex: "2a0102" }],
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

test("reads all four order contracts and checks exact V0 request and partial wire slots", async () => {
  for (const router of ["metis", "jupiterz", "dflow", "okx"]) {
    const { raw, wire, messageCommitment } = fixture(router === "jupiterz");
    const adapter = createOfflineJupiterAdapter(async ({ path, method, headers }) => {
      const uri = new URL(path, "https://fixture.invalid");
      assert.equal(method, "GET");
      assert.equal(uri.pathname, "/swap/v2/order");
      assert.deepEqual(Object.fromEntries(uri.searchParams), {
        inputMint: usdc, outputMint, amount: "1000000", taker: wallet, swapMode: "ExactIn",
        slippageBps: "50", maxSupportedTransactionVersion: "0",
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

test("execute fixture validates the exact signed packet and reports ambiguous outcomes without retry", async () => {
  const { packet, wire, messageBytes, evidence } = fixture();
  const result = await readFixture();
  assert.equal(result.kind, "transaction");
  const chain = "solana:mainnet" as const;
  const userId = "fixture-user";
  const feature = "solana:signTransaction" as const;
  const signed = await signApprovedPrivyTransaction({
    authenticatedUserId: userId, verifiedAssociatedAddresses: [wallet], selectedAddress: wallet, chain,
    encodedTransaction: packet.toString("base64"), expected: wire,
    approval: { userId, wallet, chain, messageCommitment: result.inspection.messageCommitment },
    wallet: {
      address: wallet,
      standardWallet: {
        version: "1.0.0", name: "Offline fixture", icon: "data:image/svg+xml;base64,AA==",
        chains: [chain], accounts: [{ address: wallet, publicKey: new Uint8Array(32), chains: [chain], features: [feature] }],
        features: { [feature]: { version: "1.0.0", supportedTransactionVersions: [0], signTransaction: async () => [] } },
      },
      async signTransaction({ transaction }) {
        const signed = Buffer.from(transaction);
        sign(null, messageBytes, privateFixtureKey).copy(signed, 1); // Synthetic key only.
        return { signedTransaction: signed };
      },
    },
  });
  const signature = getBase58Decoder().decode(signed.subarray(1, 65));
  const signedTransaction = Buffer.from(signed).toString("base64");
  const prepared = { order: result.order, signedTransaction, expectedWire: wire, now,
    expiresAt: evidence.lifetime.expiresAt, blockHeight: evidence.lifetime.blockHeight };
  const reply = { status: "Success", code: 0, signature, slot: "332", totalInputAmount: "1000000",
    totalOutputAmount: "200", inputAmountResult: "999000", outputAmountResult: "200" };
  const cases: [OfflineJupiterTransport, string][] = [
    [async () => ({ status: 200, body: reply }), "reported-success"],
    [async () => ({ status: 200, body: { status: "Failed", code: -3 } }), "rejected"],
    [async () => ({ status: 200, body: { status: "Failed", code: -1001 } }), "ambiguous"],
    [async () => ({ status: 500, body: { signature } }), "ambiguous"],
    [async () => ({ status: 429, body: {} }), "ambiguous"],
    [async () => ({ status: 200, body: { ...reply, totalInputAmount: "1000001" } }), "ambiguous"],
    [async () => ({ status: 200, body: null }), "ambiguous"],
    [async () => { throw new DOMException("fixture timeout", "TimeoutError"); }, "ambiguous"],
  ];
  for (const [replyWith, kind] of cases) {
    let calls = 0;
    const adapter = createOfflineJupiterAdapter(async http => {
      calls++;
      assert.equal(http.method, "POST");
      assert.equal(http.path, "/swap/v2/execute");
      assert.deepEqual(JSON.parse(http.body!), { requestId: "fixture-1", signedTransaction, lastValidBlockHeight: "121" });
      return replyWith(http);
    });
    await assert.rejects(adapter.executeFixture({ ...prepared, blockHeight: "122" }), /expired-order/);
    assert.equal(calls, 0);
    const execution = await adapter.executeFixture(prepared);
    assert.equal(execution.kind, kind);
    assert.equal(calls, 1);
  }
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
