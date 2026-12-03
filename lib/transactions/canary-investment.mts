import { blockhash, type createSolanaRpc, type Slot } from "@solana/kit";
import { mintQuantityRatio } from "../xstocks/mint-amounts.mts";
import { u64 } from "./amounts.mts";
import type { openCanaryStorage } from "./canary-storage.mts";
import { createManagedJupiterExecute } from "./jupiter-adapter.mts";
import { discoverManagedOrder, reconcileManagedOrder } from "./jupiter-recovery.mts";
import { canaryPolicy, type createCanaryReader, type readCanaryConfiguration } from "./mainnet-canary.mts";
import { decodeTransactionBase64, decodeV0Transaction, inspectV0Transaction, validateWalletSignature } from "./wire.mts";

export function createCanaryInvestment(config: NonNullable<ReturnType<typeof readCanaryConfiguration>>,
  reader: ReturnType<typeof createCanaryReader>, storage: Awaited<ReturnType<typeof openCanaryStorage>>,
  rpc: ReturnType<typeof createSolanaRpc>) {
  const execute = createManagedJupiterExecute(config.jupiterApiKey);
  const { capabilities, authorizationFrom, authorizationUntil } = config;
  function authorized() {
    const at = Date.now();
    if (!canaryPolicy.approved || !(authorizationFrom <= at && at < authorizationUntil)) throw new Error("inactive-canary-policy");
  }
  async function fresh(token: string, wallet: string, operationId: string) {
    const balance = await reader.balance(token, wallet);
    const owner = { userId: balance.userId, sessionId: balance.sessionId, wallet: balance.wallet };
    const reviewed = await storage.getExecutionEvidence(owner, operationId, balance, authorizationUntil);
    const original = decodeV0Transaction(reviewed.transaction);
    const wire = await inspectV0Transaction(reviewed.transaction, { feePayer: original.signers[0], signers: original.signers,
      recentBlockhash: original.message.lifetimeToken });
    const { order } = reviewed;
    const sponsor = order.inspection.signers;
    const scale = mintQuantityRatio("1", balance.xstock.mint, Date.now());
    if (wire.messageCommitment !== order.inspection.messageCommitment || ![2, 3].includes(wire.signers.length) ||
        wire.signers.at(-1) !== wallet || wire.occupiedSignatureSlots[0] || wire.occupiedSignatureSlots.at(-1) ||
        sponsor.length !== wire.signers.length || sponsor.some((entry, i) => entry.address !== wire.signers[i] || entry.role !==
          (i === 0 ? "market-maker" : i === sponsor.length - 1 ? "taker" : "jupiter-gas")) ||
        order.terms.quantityScale.numerator !== String(scale.numerator) || order.terms.quantityScale.denominator !== String(scale.denominator)) {
      throw new Error("changed-canary-evidence");
    }
    const abortSignal = AbortSignal.timeout(5_000);
    const valid = await rpc.isBlockhashValid(blockhash(wire.recentBlockhash), {
      commitment: "confirmed", minContextSlot: BigInt(order.inspection.blockhashSlot) as Slot,
    }).send({ abortSignal });
    const lastValid = order.inspection.providerLastValidBlockHeight;
    if (!valid.value || (lastValid !== null && (await rpc.getEpochInfo({
      commitment: "confirmed", minContextSlot: valid.context.slot,
    }).send({ abortSignal })).blockHeight > u64(lastValid)) || Date.now() >= reviewed.deadline) {
      throw new Error("expired-canary-order");
    }
    return { ...reviewed, owner, balance, wire };
  }

  return {
    canConfirm: () => canaryPolicy.approved && capabilities.approval && capabilities.reservations && capabilities.signing &&
      capabilities.execution && authorizationFrom <= Date.now() && Date.now() < authorizationUntil,
    async approve(token: string, wallet: string, id: string, commitment: string) {
      authorized();
      if (!capabilities.approval || !capabilities.reservations) throw new Error("canary-approval-disabled");
      const review = await fresh(token, wallet, id);
      return storage.reserveApproved(review.owner, id, commitment, review.balance, authorizationUntil);
    },
    async startSigning(token: string, wallet: string, id: string) {
      authorized();
      if (!capabilities.signing) throw new Error("canary-signing-disabled");
      const review = await fresh(token, wallet, id);
      await storage.startSigning(review.owner, id, review.commitment);
      const { wire } = review;
      return { transaction: review.transaction, expiresAt: review.deadline, messageCommitment: wire.messageCommitment,
        expected: { feePayer: wire.feePayer, recentBlockhash: wire.recentBlockhash, signers: wire.signers } };
    },
    async submit(token: string, wallet: string, id: string, signedTransaction: string) {
      authorized();
      if (!capabilities.execution) throw new Error("canary-execution-disabled");
      const review = await fresh(token, wallet, id);
      const slots = await validateWalletSignature(decodeTransactionBase64(review.transaction),
        decodeTransactionBase64(signedTransaction), wallet);
      if (Date.now() >= review.deadline) throw new Error("expired-canary-order");
      const attempt = await storage.claimSubmission(review.owner, id, review.commitment, slots);
      if (Date.now() >= review.deadline) return { status: "pending" as const };
      const outcome = await execute({ requestId: review.providerRequestId, signedTransaction,
        lastValidBlockHeight: review.order.inspection.providerLastValidBlockHeight, inputAtoms: review.order.terms.inputAtoms,
        outputAtoms: review.order.terms.expectedOutputAtoms });
      await storage.recordOutcome(id, attempt, outcome);
      return { status: "pending" as const };
    },
    async reconcile(token: string, wallet: string, id: string) {
      const identity = await reader.authorize(token, wallet);
      const owner = { userId: identity.userId, wallet: config.wallet };
      const row = await storage.operation(owner, id);
      if (row.status !== "pending" || !row.signer_slots || !row.attempt_id) return { status: row.status };
      const inspection = row.payload.order?.inspection;
      if (!inspection || !("blockhashSlot" in inspection) || !("simulation" in inspection) ||
          !inspection.simulation || !("effects" in inspection.simulation) ||
          !inspection.simulation.effects.balanceEffectCommitment) return { status: row.status };
      const effects = inspection.simulation.effects;
      const target = { wallet, originalTransaction: row.payload.transaction, submittedSlots: row.signer_slots,
        firstSlot: inspection.blockhashSlot, lastSlot: "18446744073709551615",
        messageCommitment: row.message_commitment, balanceEffectCommitment: inspection.simulation.effects.balanceEffectCommitment,
        cpiCommitment: effects.cpiCommitment, feeLamports: effects.feeLamports };
      let candidate = row.signature;
      if (!candidate) {
        // This search window bounds work and cannot establish absence.
        const recovery = { ...target, lastSlot: String(u64(target.firstSlot) + BigInt(1024)) };
        const stored = await storage.recoveryProgress(id, recovery);
        const progress = await discoverManagedOrder(rpc, recovery, stored.progress, Date.now());
        if (progress !== stored.progress && !(await storage.checkpointRecovery(id, recovery, stored.revision, progress))) {
          return { status: row.status };
        }
        if (progress.status === "conflict" || progress.status === "incident") return { status: row.status };
        candidate = progress.candidate?.signature ?? null;
      }
      if (!candidate) return { status: row.status };
      const finalized = await reconcileManagedOrder(rpc, target, candidate).catch(() => null);
      if (finalized && await storage.settle(id, row.attempt_id, row.signature, finalized)) return { status: finalized.kind === "finalized-success" ? "finalized" as const : "failed" as const };
      return { status: row.status };
    },
  };
}
