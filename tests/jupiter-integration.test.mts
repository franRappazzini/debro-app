import assert from "node:assert/strict";
import { createHash, createPrivateKey, createPublicKey, sign } from "node:crypto";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import postgres from "postgres";
import { address, getBase58Decoder, getCompiledTransactionMessageEncoder } from "@solana/kit";
import { checkFinancialLimits, type UsdUpperBound } from "../lib/transactions/financial-limits.mts";
import { createOfflineJupiterAdapter, type OrderRequest } from "../lib/transactions/jupiter-adapter.mts";
import { signPersistedFixture } from "../lib/transactions/fixture-workflow.mts";
import { TransactionRepository, type FixtureApproval } from "../lib/transactions/repository.mts";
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
const privateFixtureKey = createPrivateKey({ key: Buffer.concat([
  Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.alloc(32, 20),
]), format: "der", type: "pkcs8" });
const wallet = address(getBase58Decoder().decode(createPublicKey(privateFixtureKey).export({
  type: "spki", format: "der",
}).subarray(-32)));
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
    await migration.unsafe(await readFile(new URL("../db/migrations/0001_transaction_journal.sql", import.meta.url), "utf8"));
  } finally {
    migration.release();
  }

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
});
