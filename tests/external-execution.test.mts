import assert from "node:assert/strict";
import { test } from "node:test";
import { generateKeyPairSync, sign } from "node:crypto";
import { address, getBase58Decoder, getCompiledTransactionMessageEncoder } from "@solana/kit";
import { appId, createDatabase, enroll } from "./financial-regression/fixtures.mts";
import { verifiedAssets } from "../lib/market-data/verified-assets.mts";
import { openCanaryStorage } from "../lib/transactions/canary-storage.mts";
import { createJupiterManagedTrading } from "../lib/transactions/jupiter-managed-trading.mts";
import { createJupiterDiagnosticOrderGet } from "../lib/transactions/jupiter-quote-transport.mts";
import { decodeV0Transaction, resolveV0Transaction } from "../lib/transactions/wire.mts";
import { externalFixture } from "./fixtures/external-build.mts";

const asset = verifiedAssets.find(a => a.assetId === "aaplx")!;
const host = process.env.DEBRO_TEST_POSTGRES_SOCKET;

test("external AAPLx review, signed dispatch and finalized recovery on disposable PostgreSQL", { skip: !host }, async t => {
  assert.match(host!, /^\/tmp\/debro-tx-pg\.[a-zA-Z0-9]{8}$/u);
  const events: { orderId: string; stage: string; outcome: string; reason?: string }[] = [];
  t.mock.method(console, "info", (line: string) => {
    const event = JSON.parse(line);
    if (event.event === "external_build_diagnostic") events.push(event);
  });
  const db = await createDatabase("external");
  t.after(() => db.close());
  await db.apply();
  const { sql } = db;
  await enroll(sql);
  for (const direction of ["buy", "sell"] as const) await t.test(direction, async () => {
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const wallet = getBase58Decoder().decode(publicKey.export({ type: "spki", format: "der" }).subarray(-32));
    const buy = direction === "buy";
    const amount = buy ? "1000000" : "270000";
    const output = buy ? "270000" : "1000000";
    const fixture = await externalFixture(wallet, direction, amount, output, 100, buy);
    const actual = await externalFixture(wallet, direction, amount, buy ? "271000" : "1001000", 100, buy);
    const urls: URL[] = [];
    const sends: string[] = [];
    let verifiedDispatch = false;
    let confirmed = false;
    let expired = false;
    let mismatch = false;
    let changedObservation = false;
    let extraCpi = false;
    let missing = false;
    let firstAvailable = BigInt(100);
    let statusSlot = BigInt(300);
    let sessionId = "original";
    let walletKind: string | null = null;
    const userId = "test-owner";
    const now = Date.now();
    const reader = {
      authorize: async () => ({ userId, sessionId, walletKind, selectedWallet: wallet, expiresAt: Math.floor(now / 1000) + 3600 }),
      balance: async () => ({ usdc: { availableAtoms: amount }, xstock: { availableAtoms: amount,
        mint: { ...asset, scaled: true, multiplier: 1.5, validUntil: now + 60000, clock: { observedAt: now } } } }),
    } as unknown as Parameters<typeof createJupiterManagedTrading>[0]["reader"];
    const slot = BigInt(110);
    const rpc = Object.assign(fixture.rpc, {
      getBlockHeight: () => ({ send: async () => BigInt(expired ? 201 : 100) }),
      getEpochInfo: () => ({ send: async () => ({ absoluteSlot: BigInt(300), blockHeight: BigInt(expired ? 201 : 100) }) }),
      getFirstAvailableBlock: () => ({ send: async () => firstAvailable }),
      isBlockhashValid: () => ({ send: async () => ({ value: !expired }) }),
      sendTransaction: (packet: string, config: unknown) => ({ send: async () => {
        sends.push(packet);
        const [stored] = await sql`SELECT signature, execute_result FROM debro_transactions.jupiter_managed_orders
          WHERE wallet = ${wallet} AND status = 'pending'`;
        assert.equal(stored.signature, getBase58Decoder().decode(decodeV0Transaction(packet).slots[0]));
        assert.equal(stored.execute_result.packet, packet);
        assert.deepEqual(config, { encoding: "base64", skipPreflight: false, preflightCommitment: "confirmed", maxRetries: BigInt(0) });
        verifiedDispatch = true;
        if (buy) throw new Error("lost acknowledgement");
        return stored.signature;
      } }),
      getSignatureStatuses: () => ({ send: async () => ({ context: { slot: statusSlot }, value: [confirmed ? { slot, confirmationStatus: "finalized", err: null } : null] }) }),
      getTransaction: (id: string, config: { encoding: string }) => ({ send: async () => {
        if (missing) return null;
        const packet = sends[0];
        const wire = await resolveV0Transaction(decodeV0Transaction(packet));
        const meta = await actual.meta(packet);
        if (mismatch) meta.postBalances[0]--;
        if (changedObservation) meta.postTokenBalances[0] = { ...meta.postTokenBalances[0],
          uiTokenAmount: { ...meta.postTokenBalances[0].uiTokenAmount, amount: "41" } };
        if (extraCpi) meta.innerInstructions.push({ index: wire.instructions.length - 1, instructions: [] });
        const accountKeys = wire.accounts.map(({ address: pubkey, signer, writable }) => ({ pubkey, signer, writable }));
        return { version: 0, slot, meta, blockTime: 1800000000, transaction: config.encoding === "base64"
          ? [packet, "base64"] : { signatures: [id], message: { accountKeys } } };
      } }),
    });
    const storage = await openCanaryStorage(sql, appId, Date.now, rpc);
    const trading = createJupiterManagedTrading({
      config: { environment: "gecko-mainnet", network: "mainnet", tradingEnabled: true, jupiterApiKey: "fixture" },
      reader, rpc, sql, execute: async () => assert.fail("unexpected /execute"), statusLookup: async () => assert.fail("managed status"),
      orderGet: selected => createJupiterDiagnosticOrderGet(selected, { apiKey: () => "fixture", fetcher: async url => {
        urls.push(new URL(String(url)));
        return Response.json(fixture.raw);
      } }),
    });
    const review = (key: string) => trading.prepareReview("token", wallet, asset, direction, amount, key,
      undefined, buy ? undefined : { mode: "custom", bps: 100 });
    await assert.rejects(review("ambiguous"), /wallet type/);
    walletKind = "external";
    const order = await review("first");
    const { operationId: id, commitment } = order;
    assert.equal((await review("first")).operationId, id);
    assert.equal(urls.length, 1);
    assert.equal(urls[0].pathname, "/swap/v2/build");
    assert.deepEqual(Object.fromEntries(urls[0].searchParams), { inputMint: fixture.inputMint, outputMint: fixture.outputMint,
      amount, taker: wallet, slippageBps: buy ? "rtse" : "100", wrapAndUnwrapSol: "false" });
    assert.equal(order.terms.display[buy ? "output" : "input"], "0.00405");
    assert.equal(order.providerEconomics?.rentFeeLamports, buy ? "1500000" : "0");
    assert.ok(!JSON.stringify(order).includes(wallet));
    const start = () => trading.startSigning("token", wallet, id, commitment);
    const issued = await start();
    assert.equal(issued.executionMode, "build");
    assert.equal(await storage.hasHeldReservations(wallet), true);
    // Public finalized slot 480776296 included trailing one-target 26/27-byte
    // AccountInfoMulti and TokenAccountMulti. All values here are synthetic.
    const { message } = decodeV0Transaction(issued.transaction);
    const route = message.instructions.at(-1)!;
    const programAddressIndex = message.staticAccounts.length;
    const zero = Array(8).fill(0);
    const info = Uint8Array.of(6, 4, 3, 0, ...zero, 4, 1, ...zero, 0, 5, 1, 0);
    const token = Uint8Array.of(10, 4, 4, 2, ...zero, 4, 6, ...zero, 0, 3, 0, 0, 8);
    assert.deepEqual([info.length, token.length], [26, 27]);
    const assertions = [
      { programAddressIndex, accountIndices: [0], data: info },
      { programAddressIndex, accountIndices: [route.accountIndices![1]], data: token },
    ];
    // Also exercise an extra readonly wallet token account on the sell path.
    if (!buy) assertions.push({ programAddressIndex, accountIndices: [programAddressIndex + 1],
      data: Uint8Array.of(9, 5, 2, ...zero, 4) });
    const extra = [address("L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95"), ...buy ? [] : [fixture.observation]];
    const augmented = getCompiledTransactionMessageEncoder().encode({
      ...message, header: { ...message.header, numReadonlyNonSignerAccounts: message.header.numReadonlyNonSignerAccounts + extra.length },
      staticAccounts: [...message.staticAccounts, ...extra], instructions: [...message.instructions, ...assertions],
    });
    const bytes = Buffer.concat([Buffer.of(1), Buffer.alloc(64), Uint8Array.from(augmented)]);
    sign(null, bytes.subarray(65), privateKey).copy(bytes, 1);
    const packet = bytes.toString("base64");
    const submit = () => trading.submit("token", wallet, id, commitment, packet);
    sessionId = "other";
    await assert.rejects(submit());
    sessionId = "original";
    const results = await Promise.allSettled([submit(), submit()]);
    assert.equal(results.filter(r => r.status === "fulfilled").length, 1, JSON.stringify(results));
    assert.deepEqual(sends, [packet]);
    assert.ok(verifiedDispatch);
    assert.deepEqual(events.filter(e => e.orderId === id && e.stage === "rpc-submission"), [{
      event: "external_build_diagnostic", orderId: id, stage: "rpc-submission", outcome: buy ? "ambiguous" : "acknowledged",
    }]);
    await assert.rejects(trading.dismiss("token", wallet, id));
    walletKind = "embedded";
    sessionId = "other";
    assert.equal((await trading.current("token", wallet, asset.assetId)).operationId, id);
    const status = () => trading.status("token", wallet, id);
    const pending = await status();
    assert.equal(pending?.status, "pending");
    assert.ok(!JSON.stringify(pending).includes(packet));
    expired = true;
    // Neither a missing ACK nor a stale status index overrides transaction evidence.
    assert.equal((await status())?.status, "pending");
    assert.equal(await storage.hasHeldReservations(wallet), true);
    expired = false;
    confirmed = mismatch = true;
    assert.equal((await status())?.status, "pending");
    assert.equal((await storage.investmentHistory({ userId, wallet }, null, null)).trades.length, 0);
    assert.equal(events.at(-1)?.outcome, "pending");
    assert.equal(events.at(-1)?.reason, "unexpected-managed-native-cost");
    mismatch = false;
    extraCpi = true;
    assert.equal((await status())?.status, "pending");
    assert.equal(events.at(-1)?.reason, "unsupported-cpi-groups");
    extraCpi = false;
    if (!buy) {
      changedObservation = true;
      assert.equal((await status())?.status, "pending");
      assert.equal(events.at(-1)?.reason, "changed-assertion-target");
      changedObservation = false;
    }
    const settled = await status();
    assert.equal(settled?.status, "finalized");
    assert.equal(events.at(-1)?.outcome, "succeeded");
    assert.equal(settled?.settlement?.output, buy ? "0.004065" : "1.001");
    assert.equal(settled?.settlement?.nativeCosts, buy ? "0.00150512" : "0.00000512");
    assert.equal(settled?.settlementSlot, "110");
    assert.ok(settled?.portfolioEffects);
    assert.equal(await storage.latestFinalizedSlot(wallet), slot);
    assert.equal(await storage.hasHeldReservations(wallet), false);
    const history = await storage.investmentHistory({ userId, wallet }, null, null);
    assert.equal(history.trades.length, 1);
    assert.equal(history.trades[0].quantity, buy ? "0.004065" : "0.00405");
    assert.equal(history.trades[0].investment.usdc, buy ? "1" : "1.001");
    assert.equal(history.trades[0].investment.nativeCosts, settled?.settlement?.nativeCosts);
    assert.equal(urls.length, 1);
    walletKind = "external";
    const cancelled = await review("cancel");
    await trading.dismiss("token", wallet, cancelled.operationId);
    await assert.rejects(trading.startSigning("token", wallet, cancelled.operationId, cancelled.commitment));
    const bad = await review("invalid");
    const unsigned = await trading.startSigning("token", wallet, bad.operationId, bad.commitment);
    await assert.rejects(trading.submit("token", wallet, bad.operationId, bad.commitment, unsigned.transaction), /Nothing was submitted/);
    assert.equal(await storage.hasHeldReservations(wallet), false);
    assert.deepEqual(events.at(-1), {
      event: "external_build_diagnostic", orderId: bad.operationId, stage: "wallet-validation",
      outcome: "rejected", reason: "invalid-external-signing-envelope",
    });
    const changed = await review("changed-fee");
    const prepared = await trading.startSigning("token", wallet, changed.operationId, changed.commitment);
    const signed = Buffer.from(prepared.transaction, "base64");
    sign(null, signed.subarray(65), privateKey).copy(signed, 1);
    const fee = t.mock.method(rpc, "getFeeForMessage", () => ({
      send: async () => ({ context: { slot: BigInt(100) }, value: BigInt(5121) }),
    }));
    await assert.rejects(trading.submit("token", wallet, changed.operationId, changed.commitment,
      signed.toString("base64")), /Nothing was submitted/);
    fee.mock.restore();
    assert.deepEqual(events.at(-1), {
      event: "external_build_diagnostic", orderId: changed.operationId, stage: "signed-simulation",
      outcome: "rejected", phase: "simulation-pre-accounts", reason: "unexpected-network-fee",
    });
    fixture.raw.blockhashWithMetadata.blockhash.fill(3);
    const rejected = await review("failed-assertion");
    const fresh = await trading.startSigning("token", wallet, rejected.operationId, rejected.commitment);
    const invalid = Uint8Array.from(getCompiledTransactionMessageEncoder().encode({
      ...decodeV0Transaction(fresh.transaction).message,
      header: { ...message.header, numReadonlyNonSignerAccounts: message.header.numReadonlyNonSignerAccounts + 1 },
      staticAccounts: [...message.staticAccounts, extra[0]],
      // A truncated balance assertion has a supported capability but fails program decoding.
      instructions: [...message.instructions, { programAddressIndex, accountIndices: [0], data: Uint8Array.of(5, 0, 0) }],
    }));
    const malformed = Buffer.concat([Buffer.of(1), sign(null, invalid, privateKey), invalid]).toString("base64");
    const simulation = t.mock.method(rpc, "simulateTransaction", () => ({
      send: async () => ({ context: { slot: BigInt(100) }, value: {
        err: { InstructionError: [message.instructions.length, { Custom: 12345 }] },
      } }),
    }));
    await assert.rejects(trading.submit("token", wallet, rejected.operationId, rejected.commitment, malformed), /Nothing was submitted/);
    simulation.mock.restore();
    assert.deepEqual(events.at(-1), {
      event: "external_build_diagnostic", orderId: rejected.operationId, stage: "signed-simulation",
      outcome: "rejected", phase: "simulation-rpc", reason: "managed-simulation-error",
      instructionIndex: message.instructions.length, rpcError: "Custom",
    });
    assert.deepEqual(sends, [packet]);
    const abandoned = await review("abandoned");
    await trading.startSigning("token", wallet, abandoned.operationId, abandoned.commitment);
    expired = true;
    if (buy) assert.equal(await storage.hasHeldReservations(wallet), false);
    else assert.equal((await trading.current("token", wallet, asset.assetId)).operationId, null);
    assert.equal((await trading.status("token", wallet, abandoned.operationId))?.status, "expired");
    assert.equal(await storage.hasHeldReservations(wallet), false);
    expired = false;
    const stale = await review("expired");
    expired = true;
    await assert.rejects(trading.startSigning("token", wallet, stale.operationId, stale.commitment), /expired/);
    assert.deepEqual(sends, [packet]);

    // A different review, with a fresh synthetic blockhash, is lost before landing.
    expired = confirmed = false;
    fixture.raw.blockhashWithMetadata.blockhash.fill(2);
    const lost = await review("lost");
    const next = await trading.startSigning("token", wallet, lost.operationId, lost.commitment);
    const unsignedBytes = Buffer.from(next.transaction, "base64");
    sign(null, unsignedBytes.subarray(65), privateKey).copy(unsignedBytes, 1);
    await trading.submit("token", wallet, lost.operationId, lost.commitment, unsignedBytes.toString("base64"));
    const recover = () => trading.status("token", wallet, lost.operationId);
    expired = missing = true;
    firstAvailable = BigInt(101);
    assert.equal((await recover())?.status, "pending", "pruned history");
    firstAvailable = BigInt(100);
    statusSlot = BigInt(299);
    assert.equal((await recover())?.status, "pending", "lagging history");
    assert.equal(await storage.hasHeldReservations(wallet), true);
    statusSlot = BigInt(300);
    assert.equal((await recover())?.status, "failed", "expired with covered history");
    assert.equal(await storage.hasHeldReservations(wallet), false);
    assert.equal(events.at(-1)?.outcome, "expired");
    assert.equal(sends.length, 2);
  });
});
