import { address, blockhash, type createSolanaRpc, type Slot } from "@solana/kit";
import { decimalAmount, mintQuantityRatio } from "../xstocks/mint-amounts.mts";
import { u64 } from "./amounts.mts";
import type { openCanaryStorage } from "./canary-storage.mts";
import { createManagedJupiterExecute } from "./jupiter-adapter.mts";
import { advanceManagedRecovery } from "./jupiter-recovery.mts";
import { investmentAsset, type createCanaryReader, type MainnetReaderConfiguration } from "./mainnet-canary.mts";
import { decodeTransactionBase64, decodeV0Transaction, inspectV0Transaction, validateWalletSignature } from "./wire.mts";
import { historicalCampaignVersion, investmentTerms, isD4aAuthorization, isD4aManagedSaleAuthorization } from "./investment-execution-policy.mts";

export function createCanaryInvestment(config: Pick<MainnetReaderConfiguration, "tradingEnabled" | "jupiterApiKey">,
  reader: ReturnType<typeof createCanaryReader>, storage: Awaited<ReturnType<typeof openCanaryStorage>>,
  rpc: ReturnType<typeof createSolanaRpc>, execute = createManagedJupiterExecute(config.jupiterApiKey), now = Date.now) {
  function timed<A extends unknown[], R>(stage: string, action: (...args: A) => Promise<R>) {
    return async (...args: A): Promise<R> => {
      const started = performance.now();
      let succeeded = false;
      try { const result = await action(...args); succeeded = true; return result; }
      finally { console.info(JSON.stringify({ event: "investment_timing", stage,
        durationMs: Math.round(performance.now() - started), succeeded })); }
    };
  }
  const executeMeasured = timed("jupiter_execute", execute);
  const canConfirm = () => config.tradingEnabled;
  function authorized() {
    if (!canConfirm()) throw new Error("mainnet-trading-disabled");
  }
  type Identity = Awaited<ReturnType<typeof reader.authorize>>;
  async function requestIdentity(token: string, wallet: string, identity?: Identity) {
    const result = identity ?? await reader.authorize(token, wallet);
    if (result.selectedWallet !== wallet || result.expiresAt * 1000 <= now()) throw new Error("unauthorized-wallet");
    return result;
  }
  async function fresh(token: string, wallet: string, operationId: string, consent?: string, authorization?: Identity, approved = false) {
    const identity = await requestIdentity(token, wallet, authorization);
    const owner = { userId: identity.userId, sessionId: identity.sessionId, wallet };
    const review = await storage.getReview(owner, operationId, approved);
    const asset = investmentAsset(review.terms.assetId);
    if (!asset) throw new Error("unsupported-investment-asset");
    const balance = await reader.balance(token, wallet, asset, undefined, identity);
    const reviewed = await storage.getExecutionEvidence(owner, operationId, balance, approved);
    if (consent !== undefined && consent !== reviewed.commitment) throw new Error("changed-canary-review");
    const original = decodeV0Transaction(reviewed.transaction);
    const wire = await inspectV0Transaction(reviewed.transaction, { feePayer: original.signers[0], signers: original.signers,
      recentBlockhash: original.message.lifetimeToken, lookupTables: new Map(reviewed.execution.verified.settlement.lookupTables) });
    const { order } = reviewed;
    const { inspection } = order;
    const scale = mintQuantityRatio("1", balance.xstock.mint, now());
    if (wire.messageCommitment !== inspection.messageCommitment || !wire.signers.some(signer => signer === wallet) ||
        order.terms.quantityScale.numerator !== String(scale.numerator) || order.terms.quantityScale.denominator !== String(scale.denominator)) {
      throw new Error("changed-canary-evidence");
    }
    const abortSignal = AbortSignal.timeout(5_000);
    // These checks depend on the same frozen review and fresh balance, but not
    // on each other. Run them together to keep the signing-to-execute path short.
    const [refreshed] = await Promise.all([
      approved ? (async () => {
        const native = await rpc.getMultipleAccounts([address(wallet)], { encoding: "base64", commitment: "finalized",
          minContextSlot: BigInt(balance.slot) as Slot }).send({ abortSignal });
        const required = u64(reviewed.execution.verified.candidate.costs.nativeRequiredLamports);
        if (native.context.slot < BigInt(balance.slot) || u64(String(native.value[0]?.lamports ?? 0)) < required) {
          throw new Error("insufficient-canary-native-funds");
        }
        return null;
      })() : reader.revalidateExecutionOrder(reviewed.execution.verified, balance, wire.loadedAddresses),
      (async () => {
        const valid = await rpc.isBlockhashValid(blockhash(wire.recentBlockhash), {
          commitment: "confirmed", minContextSlot: BigInt(order.inspection.blockhashSlot) as Slot,
        }).send({ abortSignal });
        const lastValid = order.inspection.providerLastValidBlockHeight;
        if (!valid.value || (lastValid !== null && (await rpc.getEpochInfo({
          commitment: "confirmed", minContextSlot: valid.context.slot,
        }).send({ abortSignal })).blockHeight > u64(lastValid)) || now() >= reviewed.deadline) {
          throw new Error("expired-canary-order");
        }
      })(),
    ]);
    if (now() >= reviewed.deadline) throw new Error("expired-canary-order");
    return { ...reviewed, owner, balance, wire, refreshed };
  }

  const lifecycle = {
    canConfirm,
    prepareReview: reader.prepareExecutionOrder,
    async cancelInvestment(token: string, wallet: string, fundingId: string, authorization?: Identity) {
      const identity = await requestIdentity(token, wallet, authorization);
      return storage.cancelContinuation({ userId: identity.userId, wallet }, fundingId);
    },
    async approve(token: string, wallet: string, id: string, commitment: string, authorization?: Identity) {
      authorized();
      const review = await fresh(token, wallet, id, commitment, authorization);
      if (!review.refreshed) throw new Error("canary-refreshed-simulation-required");
      authorized();
      return storage.reserveApproved(review.owner, id, commitment, review.balance, review.refreshed.simulation);
    },
    async startSigning(token: string, wallet: string, id: string, authorization?: Identity) {
      authorized();
      const review = await fresh(token, wallet, id, undefined, authorization, true);
      authorized();
      await storage.startSigning(review.owner, id, review.commitment);
      authorized();
      const { wire } = review;
      return { transaction: review.transaction, expiresAt: review.deadline, messageCommitment: wire.messageCommitment,
        expected: { feePayer: wire.feePayer, recentBlockhash: wire.recentBlockhash, signers: wire.signers },
        lookupTables: review.execution.verified.settlement.lookupTables };
    },
    async submit(token: string, wallet: string, id: string, signedTransaction: string, authorization?: Identity) {
      authorized();
      const review = await fresh(token, wallet, id, undefined, authorization, true);
      const slots = await validateWalletSignature(decodeTransactionBase64(review.transaction),
        decodeTransactionBase64(signedTransaction), wallet);
      if (now() >= review.deadline) throw new Error("expired-canary-order");
      authorized();
      const claim = await storage.claimSubmission(review.owner, id, review.commitment, slots);
      if (now() >= claim.expiresAt) return { status: "pending" as const };
      const outcome = await executeMeasured({ requestId: claim.providerRequestId, signedTransaction,
        lastValidBlockHeight: review.order.inspection.providerLastValidBlockHeight, inputAtoms: claim.inputAtoms,
        outputAtoms: claim.outputAtoms,
        ...(review.execution.verified.settlement.managed ? { minimumOutputAtoms: claim.minimumOutputAtoms } : {}) });
      await storage.recordOutcome(id, claim.attemptId, outcome);
      return { status: "pending" as const };
    },
    async reconcile(token: string, wallet: string, id: string, authorization?: Identity) {
      const identity = await requestIdentity(token, wallet, authorization);
      const owner = { userId: identity.userId, wallet };
      const row = await storage.operation(owner, id);
      // Recovery revalidates the authorization provenance carried by the
      // durable approval before trusting its settlement commitment.
      if (row.payload.order?.policy === historicalCampaignVersion) {
        if (row.payload.slippage?.mode === "custom" && !isD4aAuthorization(row.payload.authorization)) {
          throw new Error("changed-investment-authorization");
        }
        if (row.payload.order.terms.direction === "sell" &&
            row.payload.execution?.verified.settlement.managed !== undefined &&
            (!isD4aAuthorization(row.payload.authorization) || !isD4aManagedSaleAuthorization(row.payload.managedSaleAuthorization))) {
          throw new Error("changed-investment-authorization");
        }
      }
      const leg = row.leg;
      const state = async (status: typeof row.status, recovery = false, settlement = row.reconciliation) => {
        const expiredUnsubmitted = status === "expired" && row.attempt_id === null;
        if (!leg) return expiredUnsubmitted ? { status, expiredUnsubmitted } : { status };
        const stage = recovery ? "recovery-required" : status === "pending" ?
          (leg.kind === "funding" ? "funding-pending" : "investment-pending") :
          status === "finalized" ? (leg.kind === "funding" ? row.reconciliation?.partial ? "partial-completion" : "funding-finalized" :
            "investment-finalized") :
          leg.kind === "investment" && (status === "expired" || status === "failed") ? "partial-completion" :
          status === "prepared" || status === "signing" ?
            (leg.kind === "funding" ? "funding-authorization" : leg.kind === "investment" ? "refreshed-investment-review" : "reviewing-terms") : undefined;
        let result;
        if (status === "finalized" && settlement?.inputDebitAtoms && settlement.outputCreditAtoms && leg.kind !== "funding") {
          const { terms } = row.payload.order;
          const buying = terms.direction === "buy";
          const funding = leg.kind === "investment" ? await storage.operation(owner, leg.fundingId) : null;
          const shares = buying ? settlement.outputCreditAtoms : settlement.inputDebitAtoms;
          const factor = BigInt(10) ** BigInt(terms.assetDecimals);
          const scale = terms.quantityScale;
          const quantity = decimalAmount(u64(shares) * BigInt(scale.numerator) * factor /
            BigInt(scale.denominator), terms.assetDecimals);
          const fundingCosts = funding?.reconciliation;
          const actualNative = settlement.userNetworkLamports !== undefined && settlement.userSetupLamports !== undefined &&
            (!funding || fundingCosts?.userNetworkLamports !== undefined && fundingCosts?.userSetupLamports !== undefined)
            ? u64(settlement.userNetworkLamports) + u64(settlement.userSetupLamports) +
              u64(fundingCosts?.userNetworkLamports ?? "0") + u64(fundingCosts?.userSetupLamports ?? "0") : null;
          const costs = row.payload.execution?.presentation?.costs;
          result = { direction: terms.direction, scaled: true,
            nativeCosts: actualNative === null ? undefined : decimalAmount(actualNative, 9),
            input: buying ? decimalAmount(u64(settlement.inputDebitAtoms) + u64(funding?.reconciliation?.inputDebitAtoms ?? "0"), 6) : quantity,
            output: buying ? quantity : decimalAmount(u64(settlement.outputCreditAtoms), 6),
            additional: actualNative !== null && actualNative === u64(terms.costs.userPayableAdditionalLamports) ? costs?.additional ?? null : null,
            sponsored: actualNative === BigInt(0) && costs?.sponsored === true };
        }
        const terms = row.payload.order.terms;
        return { status, stage, settlement: result,
          settlementSlot: status === "finalized" ? settlement?.slot : undefined,
          portfolioEffects: status === "finalized" && settlement?.slot && settlement.portfolioEffects
            ? { operationId: id, slot: settlement.slot, ...settlement.portfolioEffects } : undefined,
          wasPending: row.status === "pending",
          settledAt: status === "finalized" ? settlement?.blockTimeMs : undefined,
          submittedAt: row.submission_at_ms == null ? null : Number(row.submission_at_ms),
          summary: leg.kind === "funding" || !row.payload.terms.display ? undefined : {
            direction: terms.direction, input: row.payload.terms.display.input, output: row.payload.terms.display.output,
          }, declined: leg.kind === "funding" && settlement?.partial === true,
          uncertain: status === "pending" && (recovery || row.provider_kind === null || row.provider_kind === "ambiguous"),
          expiredUnsubmitted,
          canResumeSigning: status === "prepared" && canConfirm() && row.session_id === identity.sessionId && row.payload.order.policy === investmentTerms.version,
          fundingId: leg.kind === "funding" ? id : leg.kind === "investment" ? leg.fundingId : null };
      };
      if (row.status !== "pending" || !row.signer_slots || !row.attempt_id) return state(row.status);
      const inspection = row.payload.order?.inspection;
      if (!inspection || !("blockhashSlot" in inspection)) return state(row.status);
      const effects = "settlement" in inspection ? inspection.settlement :
        "simulation" in inspection && inspection.simulation && "effects" in inspection.simulation ? inspection.simulation.effects : null;
      if (!effects?.balanceEffectCommitment) return state(row.status, true);
      const target = { wallet, originalTransaction: row.payload.transaction, submittedSlots: row.signer_slots,
        firstSlot: inspection.blockhashSlot, lastSlot: "18446744073709551615",
        messageCommitment: row.message_commitment, balanceEffectCommitment: row.effect_commitment,
        cpiCommitment: effects.cpiCommitment, feeLamports: effects.feeLamports,
        ...("settlement" in inspection ? inspection.settlement : {}) };
      // The legacy writer copied the provider report into pending rows with an empty first slot.
      const knownSignature = row.signer_slots[0] === null && row.signature === row.provider_signature ? null : row.signature;
      const recovery = { ...target, lastSlot: String(u64(target.firstSlot) + BigInt(1024)) };
      const stored = await storage.recoveryProgress(id, recovery);
      const { progress, finalized } = await advanceManagedRecovery(rpc, target, recovery, stored.progress,
        row.provider_signature, knownSignature, now());
      let { revision } = stored;
      if (progress !== stored.progress) {
        if (!(await storage.checkpointRecovery(id, recovery, revision, progress))) {
          const latest = await storage.operation(owner, id);
          return state(latest.status, false, latest.reconciliation);
        }
        revision++;
      }
      if (finalized) {
        if (await storage.settle(id, row.attempt_id, row.signature, row.provider_signature, recovery, revision, finalized)) {
          return state(finalized.kind === "finalized-success" ? "finalized" : "failed", false, finalized);
        }
        const latest = await storage.operation(owner, id);
        return state(latest.status, false, latest.reconciliation);
      }
      return state(row.status, ["conflict", "incident"].includes(progress.status));
    },
  };
  return { ...lifecycle,
    prepareReview: timed("review", lifecycle.prepareReview),
    approve: timed("approval", lifecycle.approve),
    startSigning: timed("signing_preparation", lifecycle.startSigning),
    submit: timed("dispatch", lifecycle.submit),
    reconcile: timed("reconciliation", lifecycle.reconcile),
  };
}
