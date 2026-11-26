import "server-only";

import { createHash } from "node:crypto";
import { address, signature, type Base64EncodedWireTransaction } from "@debro-direct/solana-kit";
import {
  compileUnsignedTransaction, DEVNET_PROGRAM_ID, DEVNET_DSTOCK_MINT, DEVNET_DUSDC_MINT, SPL_TOKEN_PROGRAM_ID,
} from "@debro-direct/sdk";
import { base58Encode } from "./address.mts";
import { assertDevnetRpc, createDevnetRpc } from "./read.mts";
import { checkBalanceEffects, checkInnerEffects, type EffectPlan } from "./trading-effects.mts";
import { buildTradePlan, tradeCommitment } from "./trading-plan.mts";
import type { DirectIntent, TradeReview } from "./trading-intent.mts";
import { assertCompiledTrade, parseUnsignedTrade, verifiedTradeSignature } from "./trading-wire.mts";

const loader = "BPFLoaderUpgradeab1e11111111111111111111111";
const programData = address("GMWyo2TSZxCmj7g8euFLNrKRMG3FZ1sfvf81J9t1cZwL");
// ProgramData account SHA-256, including the header, confirmed on Devnet at deployment slot 526173678.
const reviewedDeployment = "c23edb021d5a9ce1e176ff52858b92c6ef44c8115e27a2bf0a393c476a721149";
export type TradeRpc = ReturnType<typeof createDevnetRpc>;

export type PreparedTrade = {
  review: TradeReview;
  effects: EffectPlan;
  unsigned: string;
  blockhash: string;
  lastValidBlockHeight: string;
};

export async function checkedTradeRpc() {
  const rpc = createDevnetRpc();
  await assertDevnetRpc(rpc);
  const { value: [program, data, ...mints], context } = await rpc.getMultipleAccounts(
    [DEVNET_PROGRAM_ID, programData, DEVNET_DSTOCK_MINT, DEVNET_DUSDC_MINT],
    { encoding: "base64", commitment: tradeCommitment },
  ).send();
  if (!program?.executable || program.owner !== loader || data?.owner !== loader || data.executable) {
    throw new Error("deployment-mismatch");
  }
  const pointer = Buffer.from(program.data[0], "base64");
  if (pointer.length !== 36 || pointer.readUInt32LE() !== 2 || base58Encode(pointer.subarray(4)) !== programData ||
    createHash("sha256").update(Buffer.from(data.data[0], "base64")).digest("hex") !== reviewedDeployment) {
    throw new Error("deployment-mismatch");
  }
  if (mints.length !== 2 || mints.some(mint => {
    if (!mint || mint.owner !== SPL_TOKEN_PROGRAM_ID || mint.executable) return true;
    const bytes = Buffer.from(mint.data[0], "base64");
    return bytes.length !== 82 || bytes[44] !== 6 || bytes[45] !== 1 || bytes.readUInt32LE(46) !== 0;
  })) throw new Error("invalid-mints");
  return { rpc, minContextSlot: context.slot };
}

export async function prepareTrade(wallet: string, intent: DirectIntent): Promise<PreparedTrade> {
  const { rpc, minContextSlot } = await checkedTradeRpc();
  const plan = await buildTradePlan(rpc, wallet, intent);
  const { value: lifetime } = await rpc.getLatestBlockhash({ commitment: tradeCommitment, minContextSlot }).send();
  const wire = compileUnsignedTransaction({
    prepared: plan.prepared, feePayer: wallet, recentBlockhash: lifetime.blockhash,
    lastValidBlockHeight: lifetime.lastValidBlockHeight,
  });
  const unsigned = Buffer.from(wire.bytes).toString("base64");
  const { message, messageBytes } = parseUnsignedTrade(unsigned, wallet);
  assertCompiledTrade(message, plan.prepared.instructions);
  if (message.lifetimeToken !== lifetime.blockhash) throw new Error("invalid-blockhash");
  const [feeResult, solResult, ...rents] = await Promise.all([
    rpc.getFeeForMessage(Buffer.from(messageBytes).toString("base64") as Parameters<TradeRpc["getFeeForMessage"]>[0],
      { commitment: tradeCommitment, minContextSlot }).send(),
    rpc.getBalance(address(wallet), { commitment: tradeCommitment, minContextSlot }).send(),
    ...plan.effects.created.map(account =>
      rpc.getMinimumBalanceForRentExemption(BigInt(account.size), { commitment: tradeCommitment }).send()),
  ]);
  const fee = feeResult.value;
  const rent = rents.reduce((sum, item) => sum + item, BigInt(0));
  if (fee === null || fee <= BigInt(0) || fee > BigInt(100_000) || rent > BigInt(20_000_000)) throw new Error("fee-unavailable");
  if (solResult.value < fee + rent) throw new Error("insufficient-sol");
  const prepared = {
    unsigned, blockhash: lifetime.blockhash, lastValidBlockHeight: String(lifetime.lastValidBlockHeight),
    review: { ...plan.review, fee: String(fee), rent: String(rent), sol: String(solResult.value) },
    effects: { ...plan.effects, created: plan.effects.created.map((account, index) => ({ ...account, rent: String(rents[index]) })) },
  };
  await simulateTrade(rpc, minContextSlot, prepared);
  return prepared;
}

export async function simulateTrade(
  rpc: TradeRpc, minContextSlot: Awaited<ReturnType<typeof checkedTradeRpc>>["minContextSlot"],
  prepared: PreparedTrade,
) {
  const { message } = parseUnsignedTrade(prepared.unsigned, prepared.review.wallet);
  const { value } = await rpc.simulateTransaction(prepared.unsigned as Base64EncodedWireTransaction, {
    encoding: "base64", commitment: tradeCommitment, minContextSlot,
    sigVerify: false, replaceRecentBlockhash: false,
  }).send();
  if (value.err !== null) throw new Error("simulation-failed");
  if (!checkBalanceEffects(message.staticAccounts, prepared.review, prepared.effects, value)) {
    throw new Error("simulation-effects-unverified");
  }
}

export async function reconcileTrade(prepared: PreparedTrade, txSignature: string) {
  const { rpc } = await checkedTradeRpc();
  const tx = await rpc.getTransaction(signature(txSignature), {
    encoding: "base64", commitment: "finalized", maxSupportedTransactionVersion: 0,
  }).send();
  if (!tx?.meta || tx.version !== 0 ||
    verifiedTradeSignature(tx.transaction[0], prepared.unsigned, prepared.review.wallet) !== txSignature) return null;
  if (tx.meta.err !== null) return { status: "failed" as const };
  const { message } = parseUnsignedTrade(prepared.unsigned, prepared.review.wallet);
  const result = checkBalanceEffects(message.staticAccounts, prepared.review, prepared.effects, tx.meta);
  if (!result || !checkInnerEffects(message.staticAccounts, prepared.review, prepared.effects, result, tx.meta.innerInstructions ?? null)) {
    return null;
  }
  return { status: "finalized" as const, closesOrder: result.closesOrder, refundAtoms: result.refundAtoms };
}
