import assert from "node:assert/strict";
import { test } from "node:test";
import type { Base64EncodedWireTransaction, Slot } from "@solana/kit";
import { logExternal, type ExternalCheck } from "../lib/transactions/external-diagnostics.mts";
import { buildExternalOrder, ExternalFundingRequired, verifyExternalSimulation } from "../lib/transactions/external-build.mts";
import { decodeV0Transaction, resolveV0Transaction } from "../lib/transactions/wire.mts";
import { externalFixture } from "./fixtures/external-build.mts";

const wallet = "11111111111111111111111111111112";

test("unsigned /build buy response fields, exact raw USDC input, RTSE, V0, priority fee and Token-2022 rent", async () => {
  const { raw, intent, rpc } = await externalFixture(wallet, "buy", "1000000", "292546", 80, true);
  const order = await buildExternalOrder(raw, { ...intent, slippageBps: undefined }, rpc);
  assert.equal(order.outputAtoms, "292546");
  assert.equal(order.minimumOutputAtoms, "290205");
  assert.equal(order.lastValidBlockHeight, "200");
  assert.equal(order.economics.networkFeeLamports, "5120");
  assert.equal(order.economics.rentFeeLamports, "1500000");
  assert.equal(order.economics.prioritizationFeeLamports, 120);
  assert.equal(order.economics.slippageBps, 80);
  const wire = await resolveV0Transaction(decodeV0Transaction(order.transaction));
  assert.equal(wire.version, 0);
  assert.deepEqual(wire.signers, [wallet]);
  assert.deepEqual(wire.occupiedSignatureSlots, [false]);
  assert.equal(Buffer.from(wire.instructions[0].data!).readUInt32LE(1), 132000);
  assert.equal(wire.instructions[2].program, raw.setupInstructions[0].programId);
  assert.equal(wire.instructions[2].data?.length ?? 0, 0);
  assert.equal(Buffer.from(wire.instructions[3].data!).toString("base64"), raw.swapInstruction.data);
});

test("sell AAPLx with custom slippage displays only the instruction-enforceable floor", async () => {
  const { raw, intent, rpc } = await externalFixture(wallet, "sell", "292546", "999588", 100);
  raw.otherAmountThreshold = "989593";
  const order = await buildExternalOrder(raw, intent, rpc);
  assert.equal(order.economics.effects.terms.inputAtoms, "292546");
  assert.equal(order.minimumOutputAtoms, "989592");
  assert.equal(order.economics.rentFeeLamports, "0");
  await assert.rejects(buildExternalOrder(raw, { ...intent, slippageBps: 50 }, rpc));
  await assert.rejects(buildExternalOrder(raw, { ...intent, quantityScale: { numerator: "1", denominator: "100000000" } }, rpc));
});

test("unaffordable account rent and priority fee prevent signing, with cost-specific funding guidance", async () => {
  const { raw, intent, rpc } = await externalFixture(wallet, "buy", "1000000", "292546", 80, true, 1505120);
  await assert.rejects(buildExternalOrder(raw, intent, rpc), error =>
    error instanceof ExternalFundingRequired && /0\.00215512 SOL.*0\.00000512.*0\.0015.*0\.00065/.test(error.message));
});

test("reject extra fees, economic edits, recipient changes, bad lifetime and failed effects", async () => {
  const { raw, intent, rpc } = await externalFixture(wallet);
  for (const patch of [
    { tipInstruction: raw.swapInstruction }, { platformFee: { feeBps: 1 } }, { inAmount: "999999" },
    { otherAmountThreshold: "1" }, { otherAmountThreshold: raw.outAmount },
    { blockhashWithMetadata: { ...raw.blockhashWithMetadata, lastValidBlockHeight: 99 } },
    { setupInstructions: [raw.swapInstruction] },
    { swapInstruction: { ...raw.swapInstruction, accounts: raw.swapInstruction.accounts.map((a, i) =>
      i === 2 ? { ...a, pubkey: wallet } : a) } },
  ]) await assert.rejects(buildExternalOrder({ ...raw, ...patch }, intent, rpc));
  for (const offset of [8, 16, 24, 26]) {
    const data = Buffer.from(raw.swapInstruction.data, "base64");
    data[offset] ^= 1;
    await assert.rejects(buildExternalOrder({ ...raw, swapInstruction: {
      ...raw.swapInstruction, data: data.toString("base64"),
    } }, intent, rpc));
  }
  await assert.rejects(buildExternalOrder(raw, intent, { ...rpc,
    getFeeForMessage: () => ({ send: async () => ({ context: { slot: BigInt(100) }, value: BigInt(5121) }) }),
  } as unknown as typeof rpc));
});

test("review fixes ATA rent and rejects either account-state race before dispatch", async () => {
  const absent = await externalFixture(wallet, "buy", "1000000", "270000", 100, true);
  const present = await externalFixture(wallet);
  for (const [initial, changed] of [[absent, present], [present, absent]]) {
    const order = await buildExternalOrder(absent.raw, initial.intent, initial.rpc);
    const wire = await resolveV0Transaction(decodeV0Transaction(order.transaction));
    assert.equal(wire.instructions.length, initial === absent ? 4 : 3);
    assert.equal(order.economics.rentFeeLamports, initial === absent ? "1500000" : "0");
    await assert.rejects(verifyExternalSimulation(changed.rpc, order.transaction, { ...initial.intent, ...order }, wire));
  }
});

test("external diagnostics preserve simulation evidence and discard untrusted details", async t => {
  const events: unknown[] = [];
  t.mock.method(console, "info", (line: string) => events.push(JSON.parse(line)));
  const { raw, intent, rpc } = await externalFixture(wallet);
  const check: ExternalCheck = { stage: "build-response" };
  await assert.rejects(buildExternalOrder(raw, intent, { ...rpc,
    getFeeForMessage: () => ({ send: async () => ({ context: { slot: BigInt(100) }, value: BigInt(5121) }) }),
  } as unknown as typeof rpc, check), error => {
    logExternal(wallet, check, "rejected", error);
    return true;
  });
  logExternal(wallet, { stage: "wallet-validation" }, "rejected", new Error("unsupported-lighthouse-capability"));
  logExternal(wallet, { stage: "signed-simulation", phase: wallet, reason: raw.swapInstruction.data },
    "rejected", new Error("secret"));
  logExternal(wallet, { stage: "reconciliation" }, "pending", new Error("invalid-submission secret"));
  const event = "external_build_diagnostic";
  assert.deepEqual(events, [
    { event, stage: "initial-simulation", outcome: "rejected", phase: "simulation-pre-accounts", reason: "unexpected-network-fee" },
    { event, stage: "lighthouse", outcome: "rejected", reason: "unsupported-lighthouse-capability" },
    { event, stage: "signed-simulation", outcome: "rejected", reason: "unclassified" },
    { event, stage: "reconciliation", outcome: "pending", reason: "unclassified" },
  ]);
});

test("simulation diagnostics bound Kit bigint indexes and never expose custom values or arbitrary categories", async t => {
  const events: unknown[] = [];
  t.mock.method(console, "info", (line: string) => events.push(JSON.parse(line)));
  const { raw, intent, rpc } = await externalFixture(wallet);
  for (const err of [{ InstructionError: [BigInt(2), { Custom: 999 }] },
    { InstructionError: [3, "ComputationalBudgetExceeded"] }, { InstructionError: [256, wallet] }, "BlockhashNotFound"]) {
    const check: ExternalCheck = { stage: "build-response" };
    await assert.rejects(buildExternalOrder(raw, intent, { ...rpc,
      simulateTransaction: (_: string, config: { accounts?: unknown }) => ({ send: async () => ({
        context: { slot: BigInt(100) }, value: { err: config.accounts ? err : null, unitsConsumed: BigInt(100000),
          replacementBlockhash: config.accounts ? null : { blockhash: wallet, lastValidBlockHeight: BigInt(200) } },
      }) }),
    } as unknown as typeof rpc, check));
    logExternal(wallet, check, "rejected");
  }
  const base = { event: "external_build_diagnostic", stage: "initial-simulation", outcome: "rejected",
    phase: "simulation-rpc", reason: "managed-simulation-error" };
  assert.deepEqual(events, [{ ...base, instructionIndex: 2, rpcError: "Custom" },
    { ...base, instructionIndex: 3, rpcError: "ComputationalBudgetExceeded" }, base, { ...base, rpcError: "BlockhashNotFound" }]);
});

test("low-CU builds reserve wallet headroom without raising the original rounded priority fee", async () => {
  // Offline swaps with the measured CU limits and prices. No rejected wallet data was retained.
  for (const [side, units, bid, priorLimit, priority] of [
    ["buy", 79389, 3633, 95267, 347], ["buy", 79389, 10001, 95267, 953],
    ["sell", 68226, 4127, 81872, 338], ["sell", 68866, 3000, 82640, 248],
    ["buy", null, 5915, 1400000, 8281], ["buy", 1200000, 2197, 1400000, 3076],
    ["sell", 68226, 0, 81872, 0],
  ] as const) {
    const { raw, intent, rpc } = await externalFixture(wallet, side, side === "sell" ? "142570" : "1000000",
      "270000", 100, side === "buy", 10000000, { units, fee: 5000 + priority });
    const price = Buffer.alloc(9);
    price[0] = 3;
    price.writeBigUInt64LE(BigInt(bid), 1);
    raw.computeBudgetInstructions[0].data = price.toString("base64");
    const order = await buildExternalOrder(raw, intent, rpc);
    const wire = await resolveV0Transaction(decodeV0Transaction(order.transaction));
    const limit = Buffer.from(wire.instructions[0].data!).readUInt32LE(1);
    const rate = Buffer.from(wire.instructions[1].data!).readBigUInt64LE(1);
    assert.equal(limit, Math.min(priorLimit + 12000, 1400000));
    assert.ok(rate <= BigInt(bid));
    assert.equal((BigInt(limit) * rate + BigInt(999999)) / BigInt(1000000), BigInt(priority));
    assert.equal(order.economics.networkFeeLamports, String(5000 + priority));
    assert.equal(order.economics.effects.terms.inputAtoms, raw.inAmount);
    assert.equal(Buffer.from(wire.instructions.at(-1)!.data!).toString("base64"), raw.swapInstruction.data);
  }
});

test("only the unsigned estimate replaces the Jupiter blockhash and review uses its paired RPC height", async () => {
  const { raw, intent, rpc } = await externalFixture(wallet, "sell");
  const calls: string[] = [];
  const replacement = { blockhash: wallet, lastValidBlockHeight: BigInt(182) };
  const node = { ...rpc, simulateTransaction(encoded: Base64EncodedWireTransaction, config: {
    encoding: "base64"; replaceRecentBlockhash: boolean; sigVerify: false; commitment: "confirmed"; minContextSlot: Slot;
  }) {
    const hash = decodeV0Transaction(encoded).message.lifetimeToken;
    calls.push(hash);
    assert.equal(config.commitment, "confirmed");
    assert.equal(config.sigVerify, false);
    assert.equal(config.minContextSlot, BigInt(100));
    if (config.replaceRecentBlockhash) return { send: async () => ({ context: { slot: BigInt(100) },
      value: { err: null, unitsConsumed: BigInt(100000), replacementBlockhash: replacement } }) };
    if (hash !== replacement.blockhash) return { send: async () => ({ context: { slot: BigInt(100) },
      value: { err: "BlockhashNotFound" } }) };
    return rpc.simulateTransaction(encoded, config);
  } } as unknown as typeof rpc;
  const order = await buildExternalOrder(raw, intent, node);
  assert.equal(calls.length, 2);
  assert.notEqual(calls[0], replacement.blockhash);
  assert.equal(calls[1], replacement.blockhash);
  assert.equal(decodeV0Transaction(order.transaction).message.lifetimeToken, replacement.blockhash);
  assert.equal(order.lastValidBlockHeight, "182");
  replacement.lastValidBlockHeight = BigInt(99);
  await assert.rejects(buildExternalOrder(raw, intent, node), /expired-build/);
  assert.equal(calls.length, 3);
});
