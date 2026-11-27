import "server-only";

import { type Base64EncodedWireTransaction } from "@debro-direct/solana-kit";
import { createFaucetSql } from "./faucet/database-config.mts";
import { explicitDevnetTradingActivation } from "./trading-activation.mts";
import { checkedTradeRpc, reconcileTrade, simulateTrade, TradeSimulationError } from "./trading-chain.mts";
import { publicTrade, tradingLedger, type TradeOwner } from "./trading-ledger.mts";
import { tradeCommitment } from "./trading-plan.mts";
import { verifiedTradeSignature } from "./trading-wire.mts";

let database: ReturnType<typeof createFaucetSql> | undefined;
export function tradeLedger() {
  const url = process.env.DEBRO_DIRECT_TRADING_DATABASE_URL;
  if (!url) return null;
  database ??= createFaucetSql(url);
  return tradingLedger(database);
}

type Ledger = NonNullable<ReturnType<typeof tradeLedger>>;

function assertActive() {
  if (!explicitDevnetTradingActivation(process.env)) throw new Error("trading-disabled");
}

/**
 * A review whose blockhash has expired can never be signed or submitted.
 * Release that exact owned row so a fresh review can be reserved, and keep the
 * public error inside the already user-readable review-unavailable state.
 */
async function ensureLiveReview(
  ledger: Ledger, owner: TradeOwner, id: string, preparation: Parameters<typeof simulateTrade>[2],
  stage: "authorize" | "submit",
) {
  const { rpc, minContextSlot } = await checkedTradeRpc();
  try {
    await simulateTrade(rpc, minContextSlot, preparation, stage);
  } catch (error) {
    if (error instanceof TradeSimulationError && error.code === "blockhash-expired") {
      await ledger.discard(owner, id);
      throw new Error("review-unavailable");
    }
    if (error instanceof TradeSimulationError) throw new Error("simulation-failed");
    throw error;
  }
  return { rpc, minContextSlot };
}

export async function grantSigning(ledger: Ledger, owner: TradeOwner, id: string) {
  assertActive();
  const row = await ledger.current(owner, id);
  if (row?.status !== "prepared") throw new Error("review-unavailable");
  await ensureLiveReview(ledger, owner, id, row.preparation, "authorize");
  assertActive();
  const granted = await ledger.beginSigning(owner, id);
  if (!granted) throw new Error("review-unavailable");
  return { result: publicTrade(granted), unsigned: granted.preparation.unsigned };
}

export async function submitSignedTrade(ledger: Ledger, owner: TradeOwner, id: string, signed: string) {
  assertActive();
  const row = await ledger.current(owner, id);
  if (!row) throw new Error("review-unavailable");
  if (row.signature) return readTradeStatus(ledger, owner, id);
  if (row.status !== "signing") throw new Error("review-unavailable");
  const { rpc, minContextSlot } = await ensureLiveReview(ledger, owner, id, row.preparation, "submit");
  const txSignature = verifiedTradeSignature(signed, row.preparation.unsigned, owner.wallet);
  if (!txSignature) throw new Error("invalid-signature");

  assertActive();
  const pending = await ledger.beginSubmission(owner, id, txSignature);
  if (!pending) return readTradeStatus(ledger, owner, id);
  try {
    assertActive();
    await rpc.sendTransaction(signed as Base64EncodedWireTransaction, {
      encoding: "base64", minContextSlot, preflightCommitment: tradeCommitment,
      skipPreflight: false, maxRetries: BigInt(0),
    }).send();
  } catch {
    // A transport error cannot tell us whether a validator received the wire.
    // Keep the exact signature pending with no resend or new signature.
  }
  return publicTrade(pending);
}

export async function readTradeStatus(ledger: Ledger, owner: TradeOwner, id: string | null) {
  const row = await ledger.current(owner, id);
  if (!row) return null;
  if (row.status !== "pending" || !row.signature) return publicTrade(row);
  try {
    const verified = await reconcileTrade(row.preparation, row.signature);
    if (!verified) return publicTrade(row);
    const updated = await ledger.settle(owner, row.id, row.signature, verified) ?? await ledger.current(owner, row.id);
    return publicTrade(updated ?? row);
  } catch {
    return publicTrade(row);
  }
}
