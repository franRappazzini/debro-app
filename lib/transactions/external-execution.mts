import type { MainnetTransactionEnvironment } from "./canary-storage.mts";
import type { ExternalCheck } from "./external-diagnostics.mts";
import type { Sql } from "postgres";
import { createHash } from "node:crypto";
import { blockhash, signature, type Base64EncodedWireTransaction, type createSolanaRpc } from "@solana/kit";
import { u64 } from "./amounts.mts";
import { decodeV0Transaction } from "./wire.mts";
import { reconcileManagedOrder, type ExternalSettlementTarget } from "./jupiter-recovery.mts";
import { verifyExternalSignature } from "./external-signature.mts";
import { verifyExternalSimulation } from "./external-build.mts";

type Rpc = ReturnType<typeof createSolanaRpc>;
type ExternalOrder = {
  id: string; wallet: string; input_mint: string; output_mint: string; input_atoms: string;
  quantity_scale: { numerator: string; denominator: string };
  transaction: string | null; minimum_output_atoms: string | null; last_valid_block_height: string | null;
  message_commitment: string | null; economics: Record<string, unknown> | null;
};

const hashPacket = (packet: string) => createHash("sha256").update(packet, "base64").digest("hex");

// No wall-clock approximation. Never release a claimed submission, even
// when the user has changed sessions or the blockhash is no longer valid.
export async function releaseExpiredApproval(sql: Sql, rpc: Rpc, wallet: string, now: () => number,
  environment: MainnetTransactionEnvironment = "gecko-mainnet") {
  const [approval] = await sql`SELECT id, last_valid_block_height FROM debro_transactions.jupiter_managed_orders
    WHERE environment = ${environment} AND wallet = ${wallet} AND status = 'approved' AND economics->>'executionMode' = 'build' LIMIT 1`;
  if (!approval) return;
  const height = await rpc.getBlockHeight({ commitment: "confirmed" }).send({ abortSignal: AbortSignal.timeout(6000) });
  if (height <= u64(approval.last_valid_block_height)) return;
  await sql`UPDATE debro_transactions.jupiter_managed_orders SET status = 'unavailable', updated_at_ms = ${now()},
    order_error = 'Order expired before submission. Review again.'
    WHERE id = ${approval.id} AND environment = ${environment} AND status = 'approved' AND submission_id IS NULL`;
}

export async function externalLifetimeValid(rpc: Rpc, row: ExternalOrder) {
  const hash = blockhash(decodeV0Transaction(row.transaction!).message.lifetimeToken);
  const abortSignal = AbortSignal.timeout(6000);
  const [height, valid] = await Promise.all([
    rpc.getBlockHeight({ commitment: "confirmed" }).send({ abortSignal }),
    rpc.isBlockhashValid(hash, { commitment: "confirmed" }).send({ abortSignal }),
  ]);
  return valid.value === true && height <= u64(row.last_valid_block_height);
}

export async function authorizeExternalPacket(rpc: Rpc, row: ExternalOrder, packet: string,
  check: ExternalCheck = { stage: "wallet-validation" }) {
  const { wire, signature, lookupTables } = await verifyExternalSignature(rpc, row.transaction!, packet, row.wallet,
    row.message_commitment!, row.economics!, check);
  check.stage = "signed-simulation";
  await verifyExternalSimulation(rpc, packet, {
    id: row.id, wallet: row.wallet, inputMint: row.input_mint, outputMint: row.output_mint,
    quantityScale: row.quantity_scale, inputAtoms: row.input_atoms, minimumOutputAtoms: row.minimum_output_atoms!,
    economics: row.economics!,
  }, wire, check);
  check.stage = "lifetime";
  if (!await externalLifetimeValid(rpc, row)) throw new Error("expired-blockhash");
  // Private until finality. Keep the lookup snapshot so later deactivation
  // cannot prevent verification of a legitimate finalized transaction.
  return { signature, packet, packetHash: hashPacket(packet), lookupTables, messageCommitment: wire.messageCommitment };
}

export async function broadcastExternalPacket(rpc: Rpc, packet: string) {
  // Even a lost acknowledgement has a known signature. Never retry here.
  await rpc.sendTransaction(packet as Base64EncodedWireTransaction, {
    encoding: "base64", skipPreflight: false, preflightCommitment: "confirmed", maxRetries: BigInt(0),
  }).send({ abortSignal: AbortSignal.timeout(15000) });
}

export async function reconcileExternalPacket(rpc: Rpc, row: ExternalOrder & {
  signature: string | null; execute_result: Record<string, unknown> | null;
}) {
  const proof = row.execute_result as Awaited<ReturnType<typeof authorizeExternalPacket>>;
  const id = signature(row.signature!);
  if (proof.signature !== id || hashPacket(proof.packet) !== proof.packetHash) throw new Error("invalid-submission");
  const abortSignal = AbortSignal.timeout(8000);
  const statuses = await rpc.getSignatureStatuses([id], { searchTransactionHistory: true }).send({ abortSignal });
  const status = statuses.value[0];
  const evidence = { signature: id, packetHash: proof.packetHash, messageCommitment: proof.messageCommitment };
  if (status === null && statuses.value.length === 1) {
    const { blockHeight, absoluteSlot } = await rpc.getEpochInfo({ commitment: "finalized" }).send({ abortSignal });
    if (typeof blockHeight !== "bigint" || blockHeight <= u64(row.last_valid_block_height) ||
        typeof absoluteSlot !== "bigint" || absoluteSlot < u64(row.economics?.firstSlot)) return null;
    const hash = blockhash(decodeV0Transaction(proof.packet).message.lifetimeToken);
    const valid = await rpc.isBlockhashValid(hash, { commitment: "finalized", minContextSlot: absoluteSlot }).send({ abortSignal });
    if (valid.value !== false) return null;
    // Nulls from a stale node or pruned ledger are not evidence of absence.
    const [firstAvailable, late, transaction] = await Promise.all([
      rpc.getFirstAvailableBlock().send({ abortSignal }),
      rpc.getSignatureStatuses([id], { searchTransactionHistory: true }).send({ abortSignal }),
      rpc.getTransaction(id, { encoding: "base64", commitment: "finalized", maxSupportedTransactionVersion: 0 }).send({ abortSignal }),
    ]);
    if (typeof firstAvailable !== "bigint" || firstAvailable > u64(row.economics?.firstSlot) ||
        typeof late.context?.slot !== "bigint" || late.context.slot < absoluteSlot ||
        late.value.length !== 1 || late.value[0] !== null || transaction !== null) return null;
    return { ...evidence, status: "expired", message: "The transaction expired without confirmation." };
  }
  if (status?.confirmationStatus !== "finalized") return null;
  const managed = row.economics!.effects as ExternalSettlementTarget["managed"];
  const receipt = await reconcileManagedOrder(rpc, {
    wallet: row.wallet, originalTransaction: proof.packet, submittedSlots: [id], statuses,
    lookupTables: proof.lookupTables, messageCommitment: proof.messageCommitment,
    feeLamports: managed.feeLamports, managed,
  }, id);
  if (receipt.kind === "finalized-failure") return { ...evidence, ...receipt, status: "failed",
    message: "The transaction failed on Solana. A network fee was charged." };
  if (!("outputCreditAtoms" in receipt)) throw new Error("missing-settlement-amounts");
  return { ...evidence, ...receipt, status: "reported-success",
    inputAtoms: receipt.inputDebitAtoms, outputAtoms: receipt.outputCreditAtoms };
}
