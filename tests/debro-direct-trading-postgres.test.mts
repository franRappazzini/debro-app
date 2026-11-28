import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createFaucetSql } from "../lib/debro-direct/faucet/database-config.mts";
import type { PreparedTrade } from "../lib/debro-direct/trading-chain.mts";
import { tradingLedger } from "../lib/debro-direct/trading-ledger.mts";
import { fixtureMaker } from "./fixtures/debro-direct.mts";

const scheme = ["postgres", ":"].join("") + "//";
function tradingTestUrl(): string | null {
  const env = process.env;
  let raw = env.DEBRO_DIRECT_TRADING_TEST_DATABASE_URL;
  if (!raw) {
    const user = env.DEBRO_DIRECT_TRADING_TEST_DB_USER;
    const password = env.DEBRO_DIRECT_TRADING_TEST_DB_PASSWORD;
    const host = env.DEBRO_DIRECT_TRADING_TEST_DB_HOST;
    const port = env.DEBRO_DIRECT_TRADING_TEST_DB_PORT;
    const name = env.DEBRO_DIRECT_TRADING_TEST_DB_NAME;
    if (!user || !password || !host || !port || !name) return null;
    raw = `${scheme}${encodeURIComponent(user)}:${encodeURIComponent(password)}@${host}:${port}/${encodeURIComponent(name)}?sslmode=disable`;
  }
  const parsed = new URL(raw);
  if (!["127.0.0.1", "localhost"].includes(parsed.hostname) || !parsed.pathname.startsWith("/debro_trade_test")) {
    throw new Error("Refusing trading integration tests against a non-disposable database");
  }
  return raw;
}
const url = tradingTestUrl();
test("trading journal serializes reservations, grants, broadcasts and settlement", { skip: !url }, async () => {
  const parsed = new URL(url!);
  assert.ok(["127.0.0.1", "localhost"].includes(parsed.hostname) && parsed.pathname.startsWith("/debro_trade_test"));
  const sql = createFaucetSql(parsed.toString());
  try {
    const schema = readFileSync(new URL("../db/migrations/0003_debro_direct_trading.sql", import.meta.url), "utf8");
    await sql.unsafe(schema);
    await sql.unsafe(schema);
    await sql`TRUNCATE debro_direct.trades`;
    const ledger = tradingLedger(sql);
    const owner = { userId: "fixture", wallet: fixtureMaker };
    const intruder = { ...owner, userId: "other" };
    const preparation: PreparedTrade = {
      review: { wallet: fixtureMaker, maker: fixtureMaker, intent: { operation: "setup" }, setupAccounts: 0,
        order: null, baseAtoms: null, quoteAtoms: null, refundAtoms: null, refundMint: null,
        fee: "5000", rent: "20", sol: "10000", makerState: null },
      effects: { created: [], transfers: [] }, unsigned: "offline", blockhash: "offline", lastValidBlockHeight: "100",
    };
    const attempts = await Promise.allSettled(Array.from({ length: 6 }, () => ledger.reserveReview(owner, preparation)));
    const reservations = attempts.filter(result => result.status === "fulfilled");
    assert.equal(reservations.length, 1);
    const { id } = reservations[0].value;
    assert.equal(await ledger.current(intruder, id), null);
    assert.equal(await ledger.beginSigning(intruder, id), null);
    const grants = await Promise.all(Array.from({ length: 6 }, () => ledger.beginSigning(owner, id)));
    assert.equal(grants.filter(Boolean).length, 1);
    const submissions = await Promise.all(Array.from({ length: 6 }, () => ledger.beginSubmission(owner, id, "offline-signature")));
    assert.equal(submissions.filter(Boolean).length, 1);
    await sql`UPDATE debro_direct.trades SET expires_at = statement_timestamp() - interval '1 hour' WHERE id = ${id}`;
    assert.equal((await ledger.current(owner, null))?.status, "pending");
    assert.equal(await ledger.discard(owner, id), null);
    await assert.rejects(ledger.reserveReview(owner, preparation), /trade-in-progress/);
    assert.equal(await ledger.settle(owner, id, "wrong-signature", { status: "finalized" }), null);
    const settlement = await Promise.all(Array.from({ length: 6 }, () =>
      ledger.settle(owner, id, "offline-signature", { status: "finalized", finalizedSlot: "527000001" })));
    assert.equal(settlement.filter(Boolean).length, 1);
    assert.equal((await ledger.current(owner, id))?.preparation.finalizedSlot, "527000001");
    const history = await ledger.history(owner);
    assert.ok(history.some(entry => entry.id === id && entry.outcome === "ready"));
    assert.equal((await ledger.history(intruder)).some(entry => entry.id === id), false);
    const followUp = { ...preparation, setupId: id };
    const order = await ledger.reserveReview(owner, followUp);
    assert.equal(order.status, "prepared");
    assert.ok(await ledger.discard(owner, order.id));
    const retry = await ledger.reserveReview(owner, followUp);
    assert.ok(await ledger.beginSigning(owner, retry.id));
    assert.ok(await ledger.beginSubmission(owner, retry.id, "follow-up-signature"));
    assert.ok(await ledger.settle(owner, retry.id, "follow-up-signature", { status: "finalized" }));
    await assert.rejects(ledger.reserveReview(owner, followUp), /review-unavailable/u);
  } finally {
    await sql.end({ timeout: 2 });
  }
});

test("an expired review discarded on the owner's authority releases the wallet for a fresh review", { skip: !url }, async () => {
  const sql = createFaucetSql(new URL(url!).toString());
  try {
    await sql.unsafe(readFileSync(new URL("../db/migrations/0003_debro_direct_trading.sql", import.meta.url), "utf8"));
    await sql`TRUNCATE debro_direct.trades`;
    const ledger = tradingLedger(sql);
    const owner = { userId: "fixture", wallet: fixtureMaker };
    const intruder = { ...owner, userId: "other" };
    const preparation: PreparedTrade = {
      review: { wallet: fixtureMaker, maker: fixtureMaker, intent: { operation: "setup" }, setupAccounts: 0,
        order: null, baseAtoms: null, quoteAtoms: null, refundAtoms: null, refundMint: null,
        fee: "5000", rent: "20", sol: "10000", makerState: null },
      effects: { created: [], transfers: [] }, unsigned: "offline", blockhash: "offline", lastValidBlockHeight: "100",
    };
    const first = await ledger.reserveReview(owner, preparation);
    // A different Privy identity cannot discard or even read this wallet's review.
    assert.equal(await ledger.current(intruder, first.id), null);
    assert.equal(await ledger.discard(intruder, first.id), null);
    assert.equal((await ledger.current(owner, first.id))?.status, "prepared");
    // Explicit expiry of an unsigned review is durable and idempotent.
    assert.equal((await ledger.discard(owner, first.id))?.status, "failed");
    assert.equal(await ledger.discard(owner, first.id), null);
    const fresh = await ledger.reserveReview(owner, preparation);
    assert.equal(fresh.status, "prepared");
    assert.notEqual(fresh.id, first.id);
    // A signed, pending trade is never discarded as an expired review.
    assert.equal(await ledger.beginSigning(owner, fresh.id) !== null, true);
    assert.equal(await ledger.beginSubmission(owner, fresh.id, "offline-signature") !== null, true);
    assert.equal(await ledger.discard(owner, fresh.id), null);
    assert.equal((await ledger.current(owner, fresh.id))?.status, "pending");
  } finally {
    await sql.end({ timeout: 2 });
  }
});
