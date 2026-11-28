import assert from "node:assert/strict";
import { AccountRole, address } from "@debro-direct/solana-kit";
import {
  ACCOUNT_DISCRIMINATORS, ACCOUNT_SIZES, ASSOCIATED_TOKEN_PROGRAM_ID, BASE_LOT_SIZE, PRICE_TICK,
  DEVNET_DSTOCK_MINT as BASE, DEVNET_DUSDC_MINT as QUOTE,
  DEVNET_PROGRAM_ID as PROGRAM, DEVNET_MARKET_ADDRESS as MARKET, SPL_TOKEN_PROGRAM_ID as TOKEN,
  SYSTEM_PROGRAM_ID as SYSTEM, deriveAssociatedTokenAddress, deriveMakerStatePda, deriveOrderPda,
  deriveVaultPda, encodeCreateOrderData, encodeFillOrderData, encodeInitializeMakerStateData,
  type DeBroRpc,
} from "@debro-direct/sdk";
import test from "node:test";
import { registerHooks } from "node:module";
import { resolve as resolveServerOnly } from "./fixtures/server-only-loader.mjs";
import { fixtureMaker } from "./fixtures/debro-direct.mts";
import { base58Decode } from "../lib/debro-direct/address.mts";
import { buildTradePlan } from "../lib/debro-direct/trading-plan.mts";

registerHooks({ resolve: resolveServerOnly });

const maker = address(fixtureMaker);
const taker = address("9KjbdVARsHXiE4wQ9o6TSqh4DqQtdspyTxZQjPktcxwJ");
const price = BigInt(2000);
const lots = BigInt(2);
const u64 = (value: bigint) => {
  const bytes = Buffer.alloc(8);
  bytes.writeBigUInt64LE(value);
  return bytes;
};
const key = (value: string) => base58Decode(value)!;

async function fixture(side: "ask" | "bid" = "ask") {
  const accounts = new Map<string, { owner: string; data: [string, "base64"]; lamports: bigint; space: bigint; executable: boolean }>();
  function add(id: string, owner: string, size: number, contents: Uint8Array[]) {
    const bytes = Buffer.alloc(size);
    Buffer.concat(contents).copy(bytes);
    accounts.set(id, { owner, data: [bytes.toString("base64"), "base64"], lamports: BigInt(1), space: BigInt(size), executable: false });
  }
  const makerState = await deriveMakerStatePda(MARKET, maker);
  const order = await deriveOrderPda(MARKET, maker, BigInt(0));
  const vault = await deriveVaultPda(order.address);
  add(MARKET, PROGRAM, ACCOUNT_SIZES.Market, [ACCOUNT_DISCRIMINATORS.Market, key(BASE), key(QUOTE), key(TOKEN),
    u64(BASE_LOT_SIZE), u64(PRICE_TICK), Uint8Array.of(6, 6, 1, 255)]);
  add(makerState.address, PROGRAM, ACCOUNT_SIZES.MakerState, [ACCOUNT_DISCRIMINATORS.MakerState, key(MARKET), key(maker),
    u64(BigInt(1)), Uint8Array.of(makerState.bump)]);
  add(order.address, PROGRAM, ACCOUNT_SIZES.Order, [ACCOUNT_DISCRIMINATORS.Order, key(maker), key(MARKET), u64(BigInt(0)),
    Uint8Array.of(side === "ask" ? 1 : 0), u64(price), u64(lots), u64(lots), Uint8Array.of(0, 0, order.bump)]);
  function tokenAccount(id: string, owner: string, mint: string, amount = BigInt(1_000_000)) {
    add(id, TOKEN, 165, [key(mint), key(owner), u64(amount), Buffer.alloc(36), Uint8Array.of(1)]);
  }
  tokenAccount(vault.address, order.address, side === "ask" ? BASE : QUOTE,
    side === "ask" ? lots * BASE_LOT_SIZE : price * lots);
  for (const owner of [maker, taker]) {
    for (const mint of [BASE, QUOTE]) tokenAccount(await deriveAssociatedTokenAddress(owner, mint), owner, mint);
  }
  const rpc = {
    getAccountInfo: (id: string) => ({ send: async () => ({ value: accounts.get(id) ?? null }) }),
  } as unknown as DeBroRpc;
  return {
    rpc, accounts, makerState: makerState.address, order: order.address, vault: vault.address,
    ata: async (owner: string, mint: string) => String(await deriveAssociatedTokenAddress(address(owner), address(mint))),
  };
}

test("an already prepared wallet proceeds directly to the requested operation", async () => {
  const { rpc } = await fixture();
  const plan = await buildTradePlan(rpc, String(maker), { operation: "create", side: "ask", price: String(price), lots: String(lots) });
  assert.equal(plan.followUp, undefined);
  assert.equal(plan.review.intent.operation, "create");
  assert.equal(plan.review.makerState, null);
  assert.equal(plan.review.setupAccounts, 0);
  assert.equal(plan.prepared.instructions.length, 1);
});

test("a first sell initializes Maker State at order 0 and the next sell uses order 1", async () => {
  const { rpc, accounts, makerState, order, vault } = await fixture();
  const initializedMakerState = accounts.get(makerState)!;
  // Pinned SDK prepare.js takes the order id from MakerState.nextOrderId and the
  // IDL stores that counter as next_order_id: u64. The reviewed #101 program
  // behavior starts at 0 and advances to 1 after the first create_order, so the
  // restored post-order state below must drive the next plan to order 1.
  assert.equal(Buffer.from(initializedMakerState.data[0], "base64").readBigUInt64LE(8 + 32 + 32), BigInt(1));
  accounts.delete(makerState);
  accounts.delete(order);
  accounts.delete(vault);
  const intent = { operation: "create", side: "ask", price: String(price), lots: String(lots) } as const;
  const create = await buildTradePlan(rpc, String(maker), intent);
  assert.equal(create.review.intent.operation, "create", "the reviewed action remains the original order");
  assert.equal(create.followUp, undefined);
  assert.equal(create.review.makerState, makerState);
  assert.equal(create.prepared.instructions.length, 2);
  assert.equal(create.prepared.instructions[0].programAddress, PROGRAM);
  assert.equal(create.prepared.instructions[1].programAddress, PROGRAM);
  assert.deepEqual(Buffer.from(create.prepared.instructions[0].data!), Buffer.from(encodeInitializeMakerStateData()));
  assert.deepEqual(Buffer.from(create.prepared.instructions[1].data!), Buffer.from(encodeCreateOrderData({
    orderId: BigInt(0), side: "ask", price, baseLots: lots, expiresAt: null,
  })));
  assert.equal(create.review.order, (await deriveOrderPda(MARKET, maker, BigInt(0))).address);
  assert.deepEqual(create.effects.created.map(item => item.size),
    [ACCOUNT_SIZES.MakerState, ACCOUNT_SIZES.Order, 165]);

  accounts.set(makerState, initializedMakerState);
  const next = await buildTradePlan(rpc, String(maker), intent);
  assert.equal(next.review.makerState, null, "the existing Maker State is reused");
  assert.equal(next.followUp, undefined);
  assert.equal(next.prepared.instructions.length, 1, "no setup is repeated for the next order");
  assert.deepEqual(Buffer.from(next.prepared.instructions[0].data!), Buffer.from(encodeCreateOrderData({
    orderId: BigInt(1), side: "ask", price, baseLots: lots, expiresAt: null,
  })));
  assert.equal(next.review.order, (await deriveOrderPda(MARKET, maker, BigInt(1))).address);
  assert.equal(next.effects.created.some(item => item.address === makerState), false);

  const preparedFill = await fixture();
  const fill = await buildTradePlan(preparedFill.rpc, String(taker), {
    operation: "fill", order: preparedFill.order, side: "ask", price: String(price), lots: String(lots),
  });
  assert.equal(fill.review.intent.operation, "fill", "a fill never initializes Maker State");
  assert.equal(fill.review.makerState, null);
  assert.equal(fill.followUp, undefined);
});

test("a create adds only its missing receiving account before the order instruction", async () => {
  const { rpc, accounts, ata } = await fixture();
  const receiving = await ata(maker, QUOTE);
  accounts.delete(receiving);
  const create = await buildTradePlan(rpc, String(maker), { operation: "create", side: "ask", price: String(price), lots: String(lots) });
  assert.equal(create.review.intent.operation, "create");
  assert.equal(create.review.setupAccounts, 1);
  assert.equal(create.review.makerState, null);
  assert.equal(create.prepared.instructions.length, 2);
  assert.equal(create.prepared.instructions[0].programAddress, ASSOCIATED_TOKEN_PROGRAM_ID);
  assert.equal(create.prepared.instructions[0].accounts?.[1].address, receiving);
  assert.equal(create.prepared.instructions[1].programAddress, PROGRAM);
  assert.deepEqual(create.effects.created.map(item => item.size), [165, ACCOUNT_SIZES.Order, 165]);
  assert.equal(create.effects.created[0].mint, QUOTE);
});

test("a fill adds only the taker's missing receiving account before the fill instruction", async () => {
  const { rpc, accounts, order, ata } = await fixture();
  const receiving = await ata(taker, BASE);
  accounts.delete(receiving);
  const fill = await buildTradePlan(rpc, String(taker), {
    operation: "fill", order, side: "ask", price: String(price), lots: String(lots),
  });
  assert.equal(fill.review.intent.operation, "fill");
  assert.equal(fill.review.setupAccounts, 1);
  assert.equal(fill.review.makerState, null);
  assert.equal(fill.prepared.instructions.length, 2);
  assert.equal(fill.prepared.instructions[0].programAddress, ASSOCIATED_TOKEN_PROGRAM_ID);
  assert.equal(fill.prepared.instructions[0].accounts?.[1].address, receiving);
  assert.equal(fill.prepared.instructions[1].programAddress, PROGRAM);
  assert.deepEqual(fill.effects.created.map(item => item.mint), [BASE]);
});

test("a fill bid creates only the taker's missing quote account with exact accounts and bytes", async () => {
  const { rpc, accounts, order, vault, ata } = await fixture("bid");
  const takerQuote = await ata(String(taker), QUOTE);
  accounts.delete(takerQuote);
  const fill = await buildTradePlan(rpc, String(taker), {
    operation: "fill", order, side: "bid", price: String(price), lots: String(lots),
  });
  assert.equal(fill.review.intent.operation, "fill");
  assert.equal(fill.review.setupAccounts, 1);
  assert.equal(fill.review.makerState, null);
  assert.equal(fill.prepared.instructions.length, 2);
  const [setup, trade] = fill.prepared.instructions;
  assert.equal(setup.programAddress, ASSOCIATED_TOKEN_PROGRAM_ID);
  assert.deepEqual(Buffer.from(setup.data!), Buffer.from(Uint8Array.of(1)));
  assert.deepEqual(setup.accounts?.map(account => [String(account.address), account.role]), [
    [String(taker), AccountRole.WRITABLE_SIGNER],
    [takerQuote, AccountRole.WRITABLE],
    [String(taker), AccountRole.READONLY],
    [String(QUOTE), AccountRole.READONLY],
    [String(SYSTEM), AccountRole.READONLY],
    [String(TOKEN), AccountRole.READONLY],
  ]);
  const takerBase = await ata(String(taker), BASE);
  const makerBase = await ata(String(maker), BASE);
  const makerQuote = await ata(String(maker), QUOTE);
  assert.equal(trade.programAddress, PROGRAM);
  assert.deepEqual(Buffer.from(trade.data!), Buffer.from(encodeFillOrderData({ orderId: BigInt(0), baseLots: lots })));
  assert.deepEqual(trade.accounts?.map(account => [String(account.address), account.role]), [
    [String(taker), AccountRole.WRITABLE_SIGNER],
    [MARKET, AccountRole.READONLY],
    [String(maker), AccountRole.WRITABLE],
    [order, AccountRole.WRITABLE],
    [vault, AccountRole.WRITABLE],
    [String(QUOTE), AccountRole.READONLY],
    [String(BASE), AccountRole.READONLY],
    [String(QUOTE), AccountRole.READONLY],
    [takerBase, AccountRole.WRITABLE],
    [takerQuote, AccountRole.WRITABLE],
    [makerBase, AccountRole.WRITABLE],
    [makerQuote, AccountRole.WRITABLE],
    [String(TOKEN), AccountRole.READONLY],
  ]);
  assert.deepEqual(fill.effects.created.map(item => ({ mint: item.mint, owner: item.owner })),
    [{ mint: QUOTE, owner: String(taker) }]);
});

test("a fill funds the maker's missing receiving account without Maker State", async () => {
  const { rpc, accounts, order, ata, makerState } = await fixture();
  const makerBase = await ata(String(maker), BASE);
  accounts.delete(makerBase);
  accounts.delete(makerState);
  const fill = await buildTradePlan(rpc, String(taker), {
    operation: "fill", order, side: "ask", price: String(price), lots: String(lots),
  });
  assert.equal(fill.review.intent.operation, "fill");
  assert.equal(fill.review.setupAccounts, 1);
  assert.equal(fill.review.makerState, null);
  assert.deepEqual(fill.effects.created.map(item => item.owner), [String(maker)]);
  assert.equal(fill.effects.created.some(item => item.size === ACCOUNT_SIZES.MakerState), false);
  assert.equal(fill.prepared.instructions[0].accounts?.[1].address, makerBase);
  assert.equal(fill.prepared.instructions[1].programAddress, PROGRAM);
});

test("a cancellation includes Maker State and its refund account in the same transaction", async () => {
  const { rpc, accounts, makerState, order, ata } = await fixture();
  accounts.delete(makerState);
  accounts.delete(await ata(maker, BASE));
  const cancel = await buildTradePlan(rpc, String(maker), { operation: "cancel", order });
  assert.equal(cancel.review.intent.operation, "cancel");
  assert.equal(cancel.followUp, undefined);
  assert.deepEqual(cancel.effects.created.map(item => item.size), [ACCOUNT_SIZES.MakerState, 165]);
  assert.deepEqual(cancel.prepared.instructions.map(ix => ix.programAddress),
    [PROGRAM, ASSOCIATED_TOKEN_PROGRAM_ID, PROGRAM]);
  await assert.rejects(buildTradePlan(rpc, String(taker), { operation: "cancel", order }), /not-order-owner/u);
});

test("a first buy initializes Maker State and the receiving account before the order", async () => {
  const { rpc, accounts, makerState, order, vault, ata } = await fixture();
  accounts.delete(makerState);
  accounts.delete(order);
  accounts.delete(vault);
  accounts.delete(await ata(maker, BASE));
  const create = await buildTradePlan(rpc, String(maker), { operation: "create", side: "bid", price: String(price), lots: String(lots) });
  assert.equal(create.review.intent.operation, "create");
  assert.equal(create.review.makerState, makerState);
  assert.deepEqual(create.effects.created.map(item => item.size),
    [ACCOUNT_SIZES.MakerState, 165, ACCOUNT_SIZES.Order, 165]);
  assert.deepEqual(create.prepared.instructions.map(ix => ix.programAddress), [PROGRAM, ASSOCIATED_TOKEN_PROGRAM_ID, PROGRAM]);
  assert.deepEqual(Buffer.from(create.prepared.instructions[2].data!), Buffer.from(encodeCreateOrderData({
    orderId: BigInt(0), side: "bid", price, baseLots: lots, expiresAt: null,
  })));
  assert.equal(create.effects.transfers[0].mint, QUOTE);
});

test("a missing funded source account fails closed even when its ATA can be created", async () => {
  const { rpc, accounts, ata } = await fixture();
  accounts.delete(await ata(maker, BASE));
  await assert.rejects(buildTradePlan(rpc, String(maker), {
    operation: "create", side: "ask", price: String(price), lots: String(lots),
  }), /INSUFFICIENT_TOKEN_BALANCE|holds 0 atoms/u);
});

test("the legacy setup path is available only as an explicit verified fallback", async () => {
  const { rpc, accounts, makerState, order, vault } = await fixture();
  accounts.delete(makerState);
  accounts.delete(order);
  accounts.delete(vault);
  const intent = { operation: "create", side: "ask", price: String(price), lots: String(lots) } as const;
  const legacy = await buildTradePlan(rpc, String(maker), intent, false, { legacyFallback: true });
  assert.equal(legacy.review.intent.operation, "setup");
  assert.deepEqual(legacy.followUp, intent);
  assert.equal(legacy.prepared.instructions.length, 1);
  await assert.rejects(buildTradePlan(rpc, String(maker), intent, true), /missing-maker-state/u);
});

test("unsupported price increments fail closed before any transaction", async () => {
  const { rpc } = await fixture();
  await assert.rejects(buildTradePlan(rpc, String(maker), {
    operation: "create", side: "ask", price: "2050", lots: String(lots),
  }), /invalid-price/u);
});

test("insufficient SOL errors carry the exact required and available amounts", async () => {
  const { InsufficientSolError } = await import("../lib/debro-direct/trading-chain.mts");
  const error = new InsufficientSolError(BigInt(12_345), BigInt(500));
  assert.equal(error.message, "insufficient-sol");
  assert.equal(error.required, BigInt(12_345));
  assert.equal(error.available, BigInt(500));
});
