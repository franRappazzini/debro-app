import assert from "node:assert/strict";
import { address } from "@debro-direct/solana-kit";
import {
  ACCOUNT_DISCRIMINATORS, ACCOUNT_SIZES, BASE_LOT_SIZE, PRICE_TICK,
  DEVNET_DSTOCK_MINT as BASE, DEVNET_DUSDC_MINT as QUOTE,
  DEVNET_PROGRAM_ID as PROGRAM, DEVNET_MARKET_ADDRESS as MARKET, SPL_TOKEN_PROGRAM_ID as TOKEN,
  deriveAssociatedTokenAddress, deriveMakerStatePda, deriveOrderPda, deriveVaultPda,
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

async function fixture() {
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
    Uint8Array.of(1), u64(price), u64(lots), u64(lots), Uint8Array.of(0, 0, order.bump)]);
  function tokenAccount(id: string, owner: string, mint: string, amount = BigInt(1_000_000)) {
    add(id, TOKEN, 165, [key(mint), key(owner), u64(amount), Buffer.alloc(36), Uint8Array.of(1)]);
  }
  tokenAccount(vault.address, order.address, BASE, lots * BASE_LOT_SIZE);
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
  assert.equal(plan.prepared.instructions.length, 1);
});

test("a missing Maker State is created only for operations that need it", async () => {
  const { rpc, accounts, makerState } = await fixture();
  accounts.delete(makerState);
  const create = await buildTradePlan(rpc, String(maker), { operation: "create", side: "ask", price: String(price), lots: String(lots) });
  assert.equal(create.review.intent.operation, "setup");
  assert.deepEqual(create.followUp, { operation: "create", side: "ask", price: String(price), lots: String(lots) });
  assert.deepEqual(create.effects.created.map(item => item.size), [ACCOUNT_SIZES.MakerState]);
  assert.ok(create.effects.created.some(item => item.address === makerState));

  const fill = await buildTradePlan(rpc, String(taker), {
    operation: "fill", order: (await fixture()).order, side: "ask", price: String(price), lots: String(lots),
  });
  assert.equal(fill.review.intent.operation, "fill", "a fill never initializes Maker State");
  assert.equal(fill.followUp, undefined);
});

test("only token accounts missing for the operation are prepared", async () => {
  const { rpc, accounts, ata } = await fixture();
  accounts.delete(await ata(maker, QUOTE));
  const create = await buildTradePlan(rpc, String(maker), { operation: "create", side: "ask", price: String(price), lots: String(lots) });
  assert.equal(create.effects.created.length, 1, "both ATAs are needed for a new order, but only the missing one is created");
  assert.equal(create.effects.created[0].mint, QUOTE);
  assert.equal(create.effects.created.some(item => item.size === ACCOUNT_SIZES.MakerState), false);

  const { rpc: freshRpc, accounts: freshAccounts, ata: freshAta } = await fixture();
  freshAccounts.delete(await freshAta(taker, BASE));
  const fill = await buildTradePlan(freshRpc, String(taker), {
    operation: "fill", order: (await fixture()).order, side: "ask", price: String(price), lots: String(lots),
  });
  assert.equal(fill.review.intent.operation, "setup");
  assert.deepEqual(fill.effects.created.map(item => item.mint), [BASE]);
  assert.equal(fill.effects.created.some(item => item.size === ACCOUNT_SIZES.MakerState), false);
  assert.deepEqual(fill.followUp, { operation: "fill", order: (await fixture()).order, side: "ask", price: String(price), lots: String(lots) });
});

test("a fill can fund the maker's missing receiving accounts without Maker State", async () => {
  const { rpc, accounts, order, ata, makerState } = await fixture();
  accounts.delete(await ata(String(maker), BASE));
  accounts.delete(makerState);
  const fill = await buildTradePlan(rpc, String(taker), {
    operation: "fill", order, side: "ask", price: String(price), lots: String(lots),
  });
  assert.equal(fill.review.intent.operation, "setup");
  assert.equal(fill.review.setupAccounts, 1);
  assert.deepEqual(fill.effects.created.map(item => item.owner), [String(maker)]);
  assert.equal(fill.effects.created.some(item => item.size === ACCOUNT_SIZES.MakerState), false);
});

test("cancellation prepares Maker State and only the escrow refund account", async () => {
  const { rpc, accounts, makerState, order, ata } = await fixture();
  accounts.delete(makerState);
  accounts.delete(await ata(maker, BASE));
  const cancel = await buildTradePlan(rpc, String(maker), { operation: "cancel", order });
  assert.equal(cancel.review.intent.operation, "setup");
  assert.deepEqual(cancel.effects.created.map(item => item.size), [ACCOUNT_SIZES.MakerState, 165]);
  assert.deepEqual(cancel.followUp, { operation: "cancel", order });
  await assert.rejects(buildTradePlan(rpc, String(taker), { operation: "cancel", order }), /not-order-owner/u);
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
