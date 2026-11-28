import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import * as kit from "@debro-direct/solana-kit";
import * as sdk from "@debro-direct/sdk";
import { AccountRole, address } from "@debro-direct/solana-kit";
import {
  ACCOUNT_DISCRIMINATORS, ACCOUNT_SIZES, BASE_LOT_SIZE, PRICE_TICK, DEVNET_PROGRAM_ID as PROGRAM,
  DEVNET_MARKET_ADDRESS as MARKET, DEVNET_DSTOCK_MINT as BASE, DEVNET_DUSDC_MINT as QUOTE,
  SPL_TOKEN_PROGRAM_ID as TOKEN, buildInitializeMakerStateInstruction, compileUnsignedTransaction,
  deriveAssociatedTokenAddress, deriveMakerStatePda, deriveOrderPda, deriveVaultPda, type DeBroRpc,
} from "@debro-direct/sdk";
import * as addresses from "../lib/debro-direct/address.mts";
import * as rpcDiagnostics from "../lib/debro-direct/faucet/payout-diagnostics.mts";
import { base58Decode, base58Encode } from "../lib/debro-direct/address.mts";
import { explicitDevnetTradingActivation } from "../lib/debro-direct/trading-activation.mts";
import { checkBalanceEffects, checkInnerEffects, type EffectPlan } from "../lib/debro-direct/trading-effects.mts";
import * as tradingEffects from "../lib/debro-direct/trading-effects.mts";
import { decimalPriceToAtoms, parseIntent, type DirectIntent, type Side, type TradeReview } from "../lib/debro-direct/trading-intent.mts";
import { assertTradeInstructions, buildTradePlan } from "../lib/debro-direct/trading-plan.mts";
import * as tradingPlan from "../lib/debro-direct/trading-plan.mts";
import { assertCompiledTrade, parseUnsignedTrade, verifiedTradeSignature, withCanonicalComputeBudget } from "../lib/debro-direct/trading-wire.mts";
import * as tradingWire from "../lib/debro-direct/trading-wire.mts";
import { computeBudgetProgram, fixtureBlockhash, fixtureMaker } from "./fixtures/debro-direct.mts";

const maker = address(fixtureMaker);
const taker = address("9KjbdVARsHXiE4wQ9o6TSqh4DqQtdspyTxZQjPktcxwJ");
const emptyWallet = address(base58Encode(Buffer.alloc(32, 27)));
const lot = BigInt(5);
const price = BigInt(2000);
const u64 = (value: bigint) => {
  const bytes = Buffer.alloc(8);
  bytes.writeBigUInt64LE(value);
  return bytes;
};
const key = (value: string) => base58Decode(value)!;

async function fixture(side: Side, takingWallet: kit.Address = taker) {
  const accounts = new Map<string, { owner: string; data: [string, "base64"]; lamports: bigint; space: bigint; executable: boolean }>();
  function add(address: string, owner: string, size: number, contents: Uint8Array[]) {
    const bytes = Buffer.alloc(size);
    Buffer.concat(contents).copy(bytes);
    accounts.set(address, { owner, data: [bytes.toString("base64"), "base64"], lamports: BigInt(1), space: BigInt(size), executable: false });
  }
  const makerState = await deriveMakerStatePda(MARKET, maker);
  const order = await deriveOrderPda(MARKET, maker, BigInt(0));
  const vault = await deriveVaultPda(order.address);
  const mint = side === "ask" ? BASE : QUOTE;
  add(MARKET, PROGRAM, ACCOUNT_SIZES.Market, [ACCOUNT_DISCRIMINATORS.Market, key(BASE), key(QUOTE), key(TOKEN),
    u64(BASE_LOT_SIZE), u64(PRICE_TICK), Uint8Array.of(6, 6, 1, 255)]);
  add(makerState.address, PROGRAM, ACCOUNT_SIZES.MakerState, [ACCOUNT_DISCRIMINATORS.MakerState, key(MARKET), key(maker),
    u64(BigInt(1)), Uint8Array.of(makerState.bump)]);
  add(order.address, PROGRAM, ACCOUNT_SIZES.Order, [ACCOUNT_DISCRIMINATORS.Order, key(maker), key(MARKET), u64(BigInt(0)),
    Uint8Array.of(side === "ask" ? 1 : 0), u64(price), u64(lot), u64(lot), Uint8Array.of(0, 0, order.bump)]);
  function tokenAccount(address: string, owner: string, mint: string, amount: bigint, state = 1) {
    add(address, TOKEN, 165, [key(mint), key(owner), u64(amount), Buffer.alloc(36), Uint8Array.of(state)]);
  }
  tokenAccount(vault.address, order.address, mint, lot * (side === "ask" ? BASE_LOT_SIZE : price));
  for (const owner of [maker, takingWallet]) {
    for (const mint of [BASE, QUOTE]) {
      tokenAccount(await deriveAssociatedTokenAddress(owner, mint), owner, mint, BigInt(10000000));
    }
  }
  const rpc = {
    getAccountInfo: (id: string) => ({ send: async () => ({ value: accounts.get(id) ?? null }) }),
  } as unknown as DeBroRpc;
  return { rpc, accounts, order: order.address, vault: vault.address, mint, tokenAccount };
}

test("activation requires exact private flag, Vercel Preview, dev3 branch and journal URL", () => {
  const config = {
    DEBRO_DIRECT_TRADING_ACTIVATION: "dev3-devnet", VERCEL_ENV: "preview",
    VERCEL_GIT_COMMIT_REF: "dev3", DEBRO_DIRECT_TRADING_DATABASE_URL: "test-sentinel",
  };
  assert.equal(explicitDevnetTradingActivation({}), false);
  assert.equal(explicitDevnetTradingActivation(config), true);
  for (const [key, value] of [["VERCEL_ENV", "production"], ["VERCEL_GIT_COMMIT_REF", "development"],
    ["DEBRO_DIRECT_TRADING_ACTIVATION", "true"], ["DEBRO_DIRECT_TRADING_DATABASE_URL", ""]]) {
    assert.equal(explicitDevnetTradingActivation({ ...config, [key]: value }), false);
  }
});

test("intent parsing rejects alternate accounts, precision loss and amount manipulation", () => {
  assert.equal(decimalPriceToAtoms("0.0001"), "100");
  assert.equal(decimalPriceToAtoms("0.0000001"), null);
  assert.equal(decimalPriceToAtoms("1e-4"), null);
  assert.equal(parseIntent({ operation: "setup", wallet: maker }), null);
  assert.equal(parseIntent({ operation: "create", side: "bid", price: 100, lots: "1" }), null);
  assert.equal(parseIntent({ operation: "create", side: "bid", price: "100", lots: "0" }), null);
  assert.equal(parseIntent({ operation: "create", side: "bid", price: "1000000001", lots: "1" }), null);
  assert.equal(parseIntent({ operation: "fill", side: "bid", price: "100", lots: "1", order: maker, payer: taker }), null);
  const buy = { operation: "create", side: "bid", price: "100", lots: "1" };
  assert.equal(parseIntent({ ...buy, computeUnitLimit: 1 }), null);
  assert.equal(parseIntent({ ...buy, microLamports: 1 }), null);
});

test("setup derives maker state plus both ATAs and reuses completed setup", async () => {
  const { rpc } = await fixture("ask");
  const setup = await buildTradePlan(rpc, emptyWallet, { operation: "setup" });
  assert.deepEqual(setup.effects.created.map(item => item.size), [81, 165, 165]);
  assert.equal(setup.review.setupAccounts, 2);
  assert.equal(setup.review.makerState, (await deriveMakerStatePda(MARKET, emptyWallet)).address);
  await assert.rejects(buildTradePlan(rpc, maker, { operation: "setup" }), /setup-complete/);
});

for (const side of ["ask", "bid"] as const) {
  test(side + " creates and fills with exact escrow mint and amounts, and only maker can cancel", async () => {
    const { rpc, order, vault, mint } = await fixture(side);
    const create = await buildTradePlan(rpc, maker, { operation: "create", side, price: String(price), lots: "2" });
    const fill = await buildTradePlan(rpc, taker, { operation: "fill", side, price: String(price), lots: "2", order });
    assert.deepEqual([create.review.baseAtoms, create.review.quoteAtoms], ["20000", "4000"]);
    assert.equal(create.effects.transfers[0].mint, mint);
    assert.equal(create.effects.transfers[0].atoms, side === "ask" ? "20000" : "4000");
    assert.equal(fill.effects.transfers[0].atoms, side === "ask" ? "4000" : "20000");
    assert.equal(fill.effects.transfers[1].from, vault);
    assert.equal(fill.effects.transfers[1].atoms, side === "ask" ? "20000" : "4000");
    await assert.rejects(buildTradePlan(rpc, taker, { operation: "fill", side, price: "2100", lots: "1", order }), /stale-order/);
    await assert.rejects(buildTradePlan(rpc, taker, { operation: "fill", side, price: String(price), lots: "6", order }));
    await assert.rejects(buildTradePlan(rpc, maker, { operation: "fill", side, price: String(price), lots: "1", order }), /self-fill/);
    await assert.rejects(buildTradePlan(rpc, taker, { operation: "cancel", order }), /not-order-owner/);
    const cancel = await buildTradePlan(rpc, maker, { operation: "cancel", order });
    assert.equal(cancel.review.refundMint, mint);
    assert.equal(cancel.review.refundAtoms, side === "ask" ? "50000" : "10000");
    assert.equal(cancel.effects.allEscrowRefund?.recipient, maker);
  });
}

test("frozen or substituted token accounts and over-limit trades fail closed", async () => {
  const { rpc, tokenAccount } = await fixture("ask");
  const ata = await deriveAssociatedTokenAddress(maker, BASE);
  tokenAccount(ata, maker, BASE, BigInt(100_000), 2);
  await assert.rejects(buildTradePlan(rpc, maker, { operation: "create", side: "ask", price: "100", lots: "1" }), /invalid-token-account/);
  tokenAccount(ata, taker, BASE, BigInt(100_000));
  await assert.rejects(buildTradePlan(rpc, maker, { operation: "create", side: "ask", price: "100", lots: "1" }), /invalid-token-account/);
  await assert.rejects(buildTradePlan(rpc, maker, { operation: "create", side: "ask", price: "100", lots: "100001" }), /amount-limit/);
});

test("v0 inspection and local Ed25519 verification reject altered policy, wire and signer", async () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const payer = address(base58Encode(publicKey.export({ format: "der", type: "spki" }).subarray(-32)));
  const ix = await buildInitializeMakerStateInstruction({ maker: payer });
  const wire = compileUnsignedTransaction({
    prepared: { instructions: [ix], actionInstruction: ix, setupInstructions: [], requiredSigners: [payer], details: {}, warnings: [] },
    feePayer: payer, recentBlockhash: fixtureBlockhash, lastValidBlockHeight: 100,
  });
  const unsigned = Buffer.from(wire.bytes).toString("base64");
  const { bytes, message, messageBytes } = parseUnsignedTrade(unsigned, payer);
  assert.doesNotThrow(() => assertCompiledTrade(message, [ix]));
  assert.throws(() => assertCompiledTrade(message, [{ ...ix, data: Uint8Array.of(0) }]), /unexpected-compiled-accounts/);
  assert.throws(() => assertTradeInstructions([{ ...ix, programAddress: TOKEN }], [ix]), /unexpected-instructions/);
  assert.throws(() => assertTradeInstructions([{ ...ix, accounts: ix.accounts?.map(acc => ({ ...acc, role: AccountRole.WRITABLE_SIGNER })) }], [ix]));
  assert.throws(() => parseUnsignedTrade(unsigned, maker), /invalid-message-accounts/);
  const signature = sign(null, messageBytes, privateKey);
  const signed = Buffer.from(bytes);
  signature.copy(signed, 1);
  assert.equal(verifiedTradeSignature(signed.toString("base64"), unsigned, payer), base58Encode(signature));
  signed[30] ^= 1;
  assert.equal(verifiedTradeSignature(signed.toString("base64"), unsigned, payer), null);
  signed[30] ^= 1;
  signed[signed.length - 1] ^= 1;
  assert.equal(verifiedTradeSignature(signed.toString("base64"), unsigned, payer), null);
});

test("transaction-specific balance and CPI evidence verifies partial fills and rejects incorrect effects", async () => {
  const { rpc, order, vault } = await fixture("ask");
  const plan = await buildTradePlan(rpc, taker, { operation: "fill", side: "ask", price: String(price), lots: "2", order });
  const effects: EffectPlan = { ...plan.effects, created: [] };
  const review: TradeReview = { ...plan.review, fee: "5000", rent: "0", sol: "100000" };
  const [quote, base] = effects.transfers;
  const keys = [taker, maker, order, vault, quote.from, quote.to, base.to, BASE, QUOTE, TOKEN];
  const balances = (source: number, makerQuote: number, vault: number, takerBase: number) =>
    [[4, QUOTE, taker, source], [5, QUOTE, maker, makerQuote], [3, BASE, order, vault], [6, BASE, taker, takerBase]]
      .map(([accountIndex, mint, owner, amount]) => ({
        accountIndex: Number(accountIndex), mint: String(mint), owner: String(owner), programId: TOKEN,
        uiTokenAmount: { amount: String(amount), decimals: 6 },
      }));
  const preBalances = [100_000, 10, 12, 15, 5, 5, 5, 5, 5, 5].map(BigInt);
  const postBalances = [95_000, 10, 12, 15, 5, 5, 5, 5, 5, 5].map(BigInt);
  const meta = {
    fee: BigInt(5000), preBalances, postBalances,
    preTokenBalances: balances(10_000, 0, 50_000, 0),
    postTokenBalances: balances(6000, 4000, 30_000, 20_000),
  };
  const result = checkBalanceEffects(keys, review, effects, meta);
  assert.ok(result);
  assert.equal(result.closesOrder, false);
  const inner = [{ index: 0, instructions: effects.transfers.map(transfer => ({
    programIdIndex: 9,
    accounts: [transfer.from, transfer.mint, transfer.to, transfer.authority].map(key => keys.indexOf(key)),
    data: base58Encode(Buffer.concat([Uint8Array.of(12), u64(BigInt(transfer.atoms)), Uint8Array.of(6)])),
  })) }];
  assert.equal(checkInnerEffects(keys, review, effects, result, inner), true);
  assert.equal(checkInnerEffects(keys, review, effects, result, null), false);
  inner[0].instructions[0].accounts[2] = 6;
  assert.equal(checkInnerEffects(keys, review, effects, result, inner), false);
  assert.equal(checkBalanceEffects(keys, review, effects, { ...meta, postTokenBalances: balances(6000, 4000, 30_000, 19_999) }), null);
  assert.equal(checkBalanceEffects(keys, review, effects, { ...meta, fee: BigInt(5001) }), null);
});

test("cancel reconciliation verifies escrow closure and the full maker refund", async () => {
  const { rpc, order, vault, mint } = await fixture("ask");
  const plan = await buildTradePlan(rpc, maker, { operation: "cancel", order });
  const effects: EffectPlan = { ...plan.effects, created: [] };
  const review: TradeReview = { ...plan.review, fee: "5000", rent: "0", sol: "100000" };
  assert.equal(review.wallet, maker, "the cancelling maker is the fee payer");
  assert.ok(effects.vault && effects.allEscrowRefund && review.order && review.maker);

  const escrow = BigInt(50_000);
  const makerAta = await deriveAssociatedTokenAddress(maker, mint);
  const keys = [maker, order, vault, makerAta, mint, TOKEN];
  const rows = (index: number, owner: string, amount: bigint) => ({
    accountIndex: index, mint: String(mint), owner, programId: TOKEN,
    uiTokenAmount: { amount: String(amount), decimals: 6 },
  });
  const preBalances = [100_000, 1_000_000, 2_000_000, 1_000_000, 1, 1].map(BigInt);
  const postBalances = [3_095_000, 0, 0, 1_000_000, 1, 1].map(BigInt);
  const meta = {
    fee: BigInt(5_000), preBalances, postBalances,
    preTokenBalances: [rows(2, order, escrow)],
    postTokenBalances: [rows(3, maker, escrow)],
  };
  const result = checkBalanceEffects(keys, review, effects, meta);
  assert.ok(result, "a fully closed escrow with refund is valid");
  assert.equal(result.closesOrder, true);
  assert.equal(result.refundAtoms, String(escrow));
  assert.equal(result.transfers.length, 1, "the refund is reconstituted as one transfer");

  const inner = [{ index: 0, instructions: [
    { programIdIndex: 5, accounts: [2, 4, 3, 1], data: base58Encode(Buffer.concat([Uint8Array.of(12), u64(escrow), Uint8Array.of(6)])) },
    { programIdIndex: 5, accounts: [2, 0, 1], data: base58Encode(Uint8Array.of(9)) },
  ] }];
  assert.equal(checkInnerEffects(keys, review, effects, result, inner), true, "transfer + close CPI are both verified");
  assert.equal(checkInnerEffects(keys, review, effects, result, [{ index: 0, instructions: inner[0].instructions.slice(0, 1) }]), false,
    "a missing close CPI must fail reconciliation");
  assert.equal(checkBalanceEffects(keys, review, effects, {
    ...meta, postTokenBalances: [rows(2, order, escrow)],
  }), null, "a vault that still holds its balance is not closed");
});

test("full-fill reconciliation closes escrow with zero refund", async () => {
  const { rpc, order, vault } = await fixture("ask");
  const plan = await buildTradePlan(rpc, taker, { operation: "fill", side: "ask", price: String(price), lots: String(lot), order });
  const effects: EffectPlan = { ...plan.effects, created: [] };
  const review: TradeReview = { ...plan.review, fee: "5000", rent: "0", sol: "100000" };
  assert.ok(effects.vault && effects.allEscrowRefund && review.order && review.maker);
  const [quote, base] = effects.transfers;
  const keys = [taker, maker, order, vault, quote.from, quote.to, base.to, BASE, QUOTE, TOKEN];
  const rows = (index: number, mint: string, owner: string, amount: bigint) => ({
    accountIndex: index, mint: String(mint), owner, programId: TOKEN,
    uiTokenAmount: { amount: String(amount), decimals: 6 },
  });
  const preBalances = [100_000, 100_000, 1_000_000, 2_000_000, 1_000_000, 1_000_000, 1_000_000, 1, 1, 1].map(BigInt);
  const postBalances = [95_000, 3_100_000, 0, 0, 1_000_000, 1_000_000, 1_000_000, 1, 1, 1].map(BigInt);
  const meta = {
    fee: BigInt(5_000), preBalances, postBalances,
    preTokenBalances: [
      rows(3, base.mint, order, BigInt(50_000)), rows(4, quote.mint, taker, BigInt(20_000)),
      rows(5, quote.mint, maker, BigInt(0)), rows(6, base.mint, taker, BigInt(0)),
    ],
    postTokenBalances: [
      rows(4, quote.mint, taker, BigInt(10_000)), rows(5, quote.mint, maker, BigInt(10_000)), rows(6, base.mint, taker, BigInt(50_000)),
    ],
  };
  const result = checkBalanceEffects(keys, review, effects, meta);
  assert.ok(result, "a full fill that consumes all escrow is valid");
  assert.equal(result.closesOrder, true);
  assert.equal(result.refundAtoms, "0", "a full fill refunds no residual escrow");
  assert.equal(result.transfers.length, 2, "no refund transfer is added");

  const cpi = (transfer: typeof quote) => ({
    programIdIndex: 9,
    accounts: [transfer.from, transfer.mint, transfer.to, transfer.authority].map(key => keys.indexOf(key)),
    data: base58Encode(Buffer.concat([Uint8Array.of(12), u64(BigInt(transfer.atoms)), Uint8Array.of(6)])),
  });
  const inner = [{ index: 0, instructions: [
    cpi(quote), cpi(base),
    { programIdIndex: 9, accounts: [3, 1, 2], data: base58Encode(Uint8Array.of(9)) },
  ] }];
  assert.equal(checkInnerEffects(keys, review, effects, result, inner), true);
});

const chainSource = ts.transpileModule(
  readFileSync(new URL("../lib/debro-direct/trading-chain.mts", import.meta.url), "utf8"),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
).outputText;

function loadOfflineChain(rpc: object, delays: number[] = [], sdkModule: object = sdk) {
  const compiled = { exports: {} };
  // Stub only the RPC boundary and the deployment digest. Exercise the real
  // compiler, prepared wire verification, simulation and reconciliation.
  const imports: Record<string, object> = {
    "server-only": {},
    "node:timers/promises": { setTimeout: async (delay: number) => { delays.push(delay); } },
    "node:crypto": { createHash: () => ({ update: () => ({
      digest: () => "c23edb021d5a9ce1e176ff52858b92c6ef44c8115e27a2bf0a393c476a721149",
    }) }) },
    "@debro-direct/solana-kit": kit,
    "@debro-direct/sdk": sdkModule,
    "./address.mts": addresses,
    "./faucet/payout-diagnostics.mts": rpcDiagnostics,
    "./read.mts": { assertDevnetRpc: async () => {}, createDevnetRpc: () => rpc },
    "./trading-effects.mts": tradingEffects,
    "./trading-plan.mts": tradingPlan,
    "./trading-wire.mts": tradingWire,
  };
  runInNewContext(chainSource, {
    exports: compiled.exports, module: compiled, Buffer, Error, console, AbortSignal, TypeError,
    require(name: string) {
      assert.ok(Object.hasOwn(imports, name), `Unexpected import: ${name}`);
      return imports[name];
    },
  });
  return compiled.exports as typeof import("../lib/debro-direct/trading-chain.mts");
}

test("signature progress separates absent, confirmed, finalized and expired evidence", async () => {
  const send = <T,>(result: T) => ({ send: async () => result });
  const txSignature = base58Encode(new Uint8Array(64));
  let statuses: { value: readonly unknown[] } = { value: [null] };
  let height = BigInt(100);
  const chain = loadOfflineChain({
    getSignatureStatuses: () => send(statuses),
    getBlockHeight: () => send(height),
  });
  let progress = await chain.readSignatureProgress(txSignature, "100");
  assert.equal(progress.status, null);
  assert.equal(progress.expired, false);
  height = BigInt(101);
  progress = await chain.readSignatureProgress(txSignature, "100");
  assert.equal(progress.status, null);
  assert.equal(progress.expired, true);
  statuses = { value: [{ confirmationStatus: "confirmed", confirmations: 1 }] };
  progress = await chain.readSignatureProgress(txSignature, "100");
  assert.equal(progress.status, "confirmed");
  assert.equal(progress.expired, false);
  statuses = { value: [{ confirmationStatus: null, confirmations: null }] };
  progress = await chain.readSignatureProgress(txSignature, "100");
  assert.equal(progress.status, "finalized");
  assert.equal(progress.expired, false);
});

const feeWithPriority = BigInt(6_000);
const accountRent = BigInt(1_000_000);

function simulationMeta(keys: readonly string[], plan: Awaited<ReturnType<typeof buildTradePlan>>) {
  const preBalances = keys.map(() => accountRent);
  preBalances[0] = feeWithPriority + BigInt(plan.effects.created.length) * accountRent;
  const postBalances = [...preBalances];
  postBalances[0] -= feeWithPriority;
  const tokenRows = (balances: Map<number, { mint: string; owner: string; amount: bigint }>) =>
    [...balances].map(([accountIndex, { mint, owner, amount }]) => ({
      accountIndex, mint, owner, programId: TOKEN, uiTokenAmount: { amount: String(amount), decimals: 6 },
    }));
  const tokenBefore = new Map<number, { mint: string; owner: string; amount: bigint }>();
  const tokenAfter = new Map(tokenBefore);
  const transfers = [...plan.effects.transfers];
  const cancel = plan.review.intent.operation === "cancel";
  if (cancel) {
    const refund = plan.effects.allEscrowRefund!;
    transfers.push({ ...refund, atoms: plan.review.refundAtoms! });
    for (const key of [plan.review.order!, refund.from]) {
      const index = keys.indexOf(key);
      postBalances[0] += preBalances[index];
      postBalances[index] = BigInt(0);
    }
  }
  for (const account of plan.effects.created) {
    const index = keys.indexOf(account.address);
    preBalances[index] = BigInt(0);
    postBalances[0] -= accountRent;
    if (account.mint && account.owner) tokenAfter.set(index, { mint: account.mint, owner: account.owner, amount: BigInt(0) });
  }
  for (const transfer of transfers) {
    const from = keys.indexOf(transfer.from);
    const to = keys.indexOf(transfer.to);
    const amount = BigInt(transfer.atoms);
    tokenBefore.set(from, { mint: transfer.mint, owner: transfer.authority, amount });
    if (!cancel) tokenAfter.set(from, { ...tokenBefore.get(from)!, amount: BigInt(0) });
    tokenAfter.set(to, { mint: transfer.mint, owner: transfer.recipient, amount });
  }
  return {
    fee: feeWithPriority, err: null, preBalances, postBalances,
    preTokenBalances: tokenRows(tokenBefore), postTokenBalances: tokenRows(tokenAfter),
  };
}

test("server prepares, verifies, prices and simulates the canonical wire for every trade operation", async () => {
  const loader = "BPFLoaderUpgradeab1e11111111111111111111111";
  const pointer = Buffer.concat([Buffer.from([2, 0, 0, 0]), key("GMWyo2TSZxCmj7g8euFLNrKRMG3FZ1sfvf81J9t1cZwL")]);
  const mint = Buffer.alloc(82);
  mint.set([6, 1], 44);
  const program = { owner: loader, executable: true, data: [pointer.toString("base64")] };
  const programData = { owner: loader, executable: false, data: [""] };
  const mintAccount = { owner: TOKEN, executable: false, data: [mint.toString("base64")] };
  const send = <T,>(result: T) => ({ send: async () => result });
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const fillPayer = address(base58Encode(publicKey.export({ format: "der", type: "spki" }).subarray(-32)));
  for (const side of ["ask", "bid"] as const) {
    const { rpc, accounts, order, tokenAccount } = await fixture(side, fillPayer);
    // An atomic Create can initialize accounts, but it cannot invent a funded
    // source balance. Give the new wallet only the source it will spend.
    const fundedMint = side === "ask" ? BASE : QUOTE;
    tokenAccount(await deriveAssociatedTokenAddress(emptyWallet, fundedMint), emptyWallet, fundedMint, BigInt(10_000_000));
    const create = { operation: "create", side, price: String(price), lots: "2" } as const;
    const cases: [string, DirectIntent][] = [
      [maker, create],
      [fillPayer, { ...create, operation: "fill", order }],
      [maker, { operation: "cancel", order }],
      [emptyWallet, create], // required Setup is included in the same atomic plan
      [emptyWallet, { operation: "setup" }],
    ];
    for (const [payer, intent] of cases) {
      const plan = await buildTradePlan(rpc, payer, intent);
      const original = [...plan.prepared.instructions];
      const expected = withCanonicalComputeBudget(original);
      assert.deepEqual(expected.slice(2), original);
      assert.throws(() => withCanonicalComputeBudget(expected), /unexpected-compute-budget/);
      let available = feeWithPriority + BigInt(plan.effects.created.length) * accountRent;
      let quotedFee = feeWithPriority;
      let failSimulation = false;
      let pricedMessage: string | undefined;
      let simulatedWire: string | undefined;
      const context = { slot: BigInt(20) };
      const delays: number[] = [];
      const observedFloors: bigint[] = [];
      const makerState = (await deriveMakerStatePda(MARKET, address(payer))).address;
      const accountErrors: (Error | "missing" | "stale")[] = [];
      let simulateError: unknown;
      const finalized = new Map<string, { version: number; slot: bigint; transaction: [string, string]; meta: object }>();
      const chain = loadOfflineChain({
        ...rpc,
        getAccountInfo(key: kit.Address, config: { minContextSlot: bigint }) {
          observedFloors.push(config.minContextSlot);
          return { send: async () => {
            const fault = key === makerState ? accountErrors.shift() : undefined;
            if (fault instanceof Error) throw fault;
            if (fault === "stale") return { context: { slot: BigInt(9) }, value: null };
            if (fault === "missing") return { context, value: null };
            return { ...await rpc.getAccountInfo(key).send(), context };
          } };
        },
        getMultipleAccounts(keys: readonly string[], config: { minContextSlot: bigint }) {
          if (keys[0] === PROGRAM) {
            return send({ value: [program, programData, mintAccount, mintAccount], context: { slot: BigInt(10) } });
          }
          observedFloors.push(config.minContextSlot);
          const fault = keys.includes(makerState) ? accountErrors.shift() : undefined;
          if (fault instanceof Error) throw fault;
          if (fault === "stale") return send({ value: keys.map(() => null), context: { slot: BigInt(9) } });
          return send({ value: keys.map(id => fault === "missing" && id === makerState ? null : accounts.get(id) ?? null), context });
        },
        getLatestBlockhash: (config: { minContextSlot: bigint }) => {
          assert.equal(config.minContextSlot, context.slot);
          return send({ context, value: { blockhash: fixtureBlockhash, lastValidBlockHeight: BigInt(100) } });
        },
        getFeeForMessage(encoded: string) {
          const message = kit.getCompiledTransactionMessageDecoder().decode(Buffer.from(encoded, "base64"));
          assert.ok(message.version === 0);
          assertCompiledTrade(message, expected);
          assert.equal(message.staticAccounts[0], payer);
          const budget = message.instructions.filter(ix => message.staticAccounts[ix.programAddressIndex] === computeBudgetProgram);
          assert.equal(budget.length, 2);
          assert.deepEqual(budget, message.instructions.slice(0, 2));
          assert.deepEqual(budget.map(ix => Buffer.from(ix.data!).toString("hex")), ["0240420f00", "03e803000000000000"]);
          pricedMessage = encoded;
          return send({ value: quotedFee, context });
        },
        getBalance: () => send({ value: available, context }),
        getMinimumBalanceForRentExemption: () => send(accountRent),
        simulateTransaction(encoded: string, config: { sigVerify: boolean; replaceRecentBlockhash: boolean }) {
          const { message, messageBytes } = parseUnsignedTrade(encoded, payer);
          assert.equal(Buffer.from(messageBytes).toString("base64"), pricedMessage);
          assert.equal(config.sigVerify, false);
          assert.equal(config.replaceRecentBlockhash, false);
          simulatedWire = encoded;
          return send({ context, value: { ...simulationMeta(message.staticAccounts, plan), err: simulateError ?? (failSimulation ? "failure" : null) } });
        },
        getTransaction(signature: string, config: { commitment: string; maxSupportedTransactionVersion: number }) {
          assert.equal(config.commitment, "finalized");
          assert.equal(config.maxSupportedTransactionVersion, 0);
          return send(finalized.get(signature));
        },
      }, delays);
      const prepared = await chain.prepareTrade(payer, intent);
      assert.equal(prepared.unsigned, simulatedWire);
      assert.ok(Buffer.from(prepared.unsigned, "base64").length <= 1232);
      assert.equal(prepared.review.fee, String(feeWithPriority));
      assert.equal(prepared.review.sol, String(available));
      assert.equal(prepared.review.rent, String(available - feeWithPriority));
      assert.equal(prepared.review.intent.operation, plan.review.intent.operation);
      assert.deepEqual(prepared.followUp, plan.followUp ?? null);
      if (payer === maker && intent.operation === "create" && side === "ask") {
        observedFloors.length = 0;
        accountErrors.push("stale", new DOMException("private timeout detail", "TimeoutError"));
        const retried = await chain.prepareTrade(payer, intent);
        assert.equal(retried.review.intent.operation, "create");
        assert.equal(retried.followUp, null);
        assert.ok(observedFloors.every(slot => slot >= BigInt(10)));
        assert.deepEqual(delays.splice(0), [250, 750]);

        accountErrors.push(new DOMException("private timeout detail", "TimeoutError"), new rpcDiagnostics.FaucetRpcRateLimitError());
        assert.equal((await chain.prepareTrade(payer, intent)).review.intent.operation, "create");
        assert.deepEqual(delays.splice(0), [250, 750]);

        simulateError = { InstructionError: [2, { Custom: 7 }] };
        await assert.rejects(chain.prepareTrade(payer, intent), /simulation-instruction-error/u);
        assert.deepEqual(delays, [], "a program rejection is never automatically retried");
      }
      if (intent.operation !== "fill") continue;

      const { bytes, message, messageBytes } = parseUnsignedTrade(prepared.unsigned, payer);
      const keys = message.staticAccounts;
      const meta = simulationMeta(keys, plan);
      const signature = sign(null, messageBytes, privateKey);
      const signatureId = base58Encode(signature);
      signature.copy(bytes, 1);
      const innerInstructions = [{ index: 2, instructions: plan.effects.transfers.map(transfer => ({
        programIdIndex: keys.indexOf(TOKEN),
        accounts: [transfer.from, transfer.mint, transfer.to, transfer.authority].map(key => keys.indexOf(address(key))),
        data: base58Encode(Buffer.concat([Uint8Array.of(12), u64(BigInt(transfer.atoms)), Uint8Array.of(6)])),
      })) }];
      finalized.set(signatureId, { version: 0, slot: BigInt(21), transaction: [bytes.toString("base64"), "base64"], meta: { ...meta, innerInstructions } });
      assert.deepEqual({ ...await chain.reconcileTrade(prepared, signatureId) },
        { status: "finalized", finalizedSlot: "21", closesOrder: false, refundAtoms: undefined });
      meta.postBalances[keys.indexOf(address(computeBudgetProgram))] += BigInt(1);
      assert.equal(await chain.reconcileTrade(prepared, signatureId), null);

      available -= BigInt(1);
      simulatedWire = undefined;
      await assert.rejects(chain.prepareTrade(payer, intent), { message: "insufficient-sol", required: feeWithPriority, available });
      quotedFee = BigInt(100_001);
      await assert.rejects(chain.prepareTrade(payer, intent), { message: "fee-unavailable" });
      assert.equal(simulatedWire, undefined);
      available = quotedFee = feeWithPriority;
      failSimulation = true;
      await assert.rejects(chain.prepareTrade(payer, intent), { message: "simulation-failed" });
    }
  }
});

type FallbackCase = { wireLimit?: boolean; computeLimit?: boolean; noSetup?: boolean };

async function fallbackHarness(options: FallbackCase = {}) {
  const { rpc, accounts, order, vault } = await fixture("ask");
  const makerState = (await deriveMakerStatePda(MARKET, maker)).address;
  const quoteAta = await deriveAssociatedTokenAddress(maker, QUOTE);
  if (!options.noSetup) {
    accounts.delete(makerState);
    accounts.delete(quoteAta);
    accounts.delete(order);
    accounts.delete(vault);
  }
  const intent = { operation: "create", side: "ask", price: String(price), lots: String(lot) } as const;
  const legacyPlan = await buildTradePlan(rpc, String(maker), intent, false, { legacyFallback: true });
  const send = <T,>(result: T) => ({ send: async () => result });
  const context = { slot: BigInt(20) };
  const loader = "BPFLoaderUpgradeab1e11111111111111111111111";
  const pointer = Buffer.concat([Buffer.from([2, 0, 0, 0]), key("GMWyo2TSZxCmj7g8euFLNrKRMG3FZ1sfvf81J9t1cZwL")]);
  const mint = Buffer.alloc(82);
  mint.set([6, 1], 44);
  const program = { owner: loader, executable: true, data: [pointer.toString("base64")] };
  const programData = { owner: loader, executable: false, data: [""] };
  const mintAccount = { owner: TOKEN, executable: false, data: [mint.toString("base64")] };
  let compileCalls = 0;
  let simulateCalls = 0;
  const sdkOverride = options.wireLimit ? {
    ...sdk,
    compileUnsignedTransaction(input: Parameters<typeof sdk.compileUnsignedTransaction>[0]) {
      compileCalls += 1;
      if (compileCalls === 1) throw new Error("Compiled unsigned transaction is 2000 bytes, exceeding the Solana v0 1232-byte wire limit.");
      return sdk.compileUnsignedTransaction(input);
    },
  } as typeof sdk : sdk;
  const chain = loadOfflineChain({
    ...rpc,
    getMultipleAccounts(keys: readonly string[]) {
      return keys[0] === PROGRAM
        ? send({ value: [program, programData, mintAccount, mintAccount], context: { slot: BigInt(10) } })
        : send({ value: keys.map(id => accounts.get(id) ?? null), context });
    },
    getAccountInfo(key: string) {
      return { send: async () => ({ value: (await rpc.getAccountInfo(address(key)).send()).value, context }) };
    },
    getLatestBlockhash: () => send({ context, value: { blockhash: fixtureBlockhash, lastValidBlockHeight: BigInt(100) } }),
    getFeeForMessage: () => send({ value: feeWithPriority, context }),
    getBalance: () => send({ value: feeWithPriority + BigInt(20_000_000), context }),
    getMinimumBalanceForRentExemption: () => send(accountRent),
    simulateTransaction(encoded: string) {
      simulateCalls += 1;
      if (options.computeLimit && simulateCalls === 1) {
        return send({ context, value: { err: { InstructionError: [2, "ComputationalBudgetExceeded"] },
          preBalances: [], postBalances: [], preTokenBalances: [], postTokenBalances: [] } });
      }
      const { message } = parseUnsignedTrade(encoded, String(maker));
      return send({ context, value: { ...simulationMeta(message.staticAccounts, legacyPlan), err: null } });
    },
    getBlockHeight: () => send(BigInt(20)),
    isBlockhashValid: () => send({ value: true, context }),
  }, [], sdkOverride);
  return { chain, intent, legacyPlan, stats: () => ({ compileCalls, simulateCalls }) };
}

test("a verified wire overflow uses one legacy setup review and reports the fallback", async () => {
  const harness = await fallbackHarness({ wireLimit: true });
  const prepared = await harness.chain.prepareTrade(String(maker), harness.intent);
  assert.equal(prepared.review.atomicFallback, "wire-limit");
  assert.equal(prepared.review.intent.operation, "setup");
  assert.deepEqual(prepared.followUp, harness.intent);
  assert.equal(prepared.review.setupAccounts, 1);
  assert.equal(prepared.review.rent, String(accountRent * BigInt(2)));
  assert.deepEqual(harness.stats(), { compileCalls: 2, simulateCalls: 1 });
});

test("a verified compute-budget overflow uses one legacy setup review and reports the fallback", async () => {
  const harness = await fallbackHarness({ computeLimit: true });
  const prepared = await harness.chain.prepareTrade(String(maker), harness.intent);
  assert.equal(prepared.review.atomicFallback, "compute-budget");
  assert.equal(prepared.review.intent.operation, "setup");
  assert.deepEqual(prepared.followUp, harness.intent);
  assert.deepEqual(harness.stats(), { compileCalls: 0, simulateCalls: 2 });
});

test("a verified oversize combination without setup fails closed instead of adding setup", async () => {
  const harness = await fallbackHarness({ wireLimit: true, noSetup: true });
  await assert.rejects(harness.chain.prepareTrade(String(maker), harness.intent), /1232-byte wire limit/u);
  assert.deepEqual(harness.stats(), { compileCalls: 1, simulateCalls: 0 });
});

test("the canonical prefix still enforces the SDK v0 packet limit", async () => {
  const ix = await buildInitializeMakerStateInstruction({ maker });
  const actionInstruction = { ...ix, data: new Uint8Array(940) };
  const prepared = { instructions: [actionInstruction], actionInstruction, setupInstructions: [],
    requiredSigners: [maker], details: {}, warnings: [] };
  const input = { prepared, feePayer: maker, recentBlockhash: fixtureBlockhash, lastValidBlockHeight: 100 };
  assert.ok(compileUnsignedTransaction(input).bytes.length <= 1232);
  assert.throws(() => compileUnsignedTransaction({
    ...input, prepared: { ...prepared, instructions: withCanonicalComputeBudget(prepared.instructions) },
  }), /1232-byte wire limit/);
});
