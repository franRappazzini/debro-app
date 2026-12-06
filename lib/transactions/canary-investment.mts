import { blockhash, type createSolanaRpc, type Slot } from "@solana/kit";
import { decimalAmount, mintQuantityRatio } from "../xstocks/mint-amounts.mts";
import { u64 } from "./amounts.mts";
import type { openCanaryStorage } from "./canary-storage.mts";
import { createManagedJupiterExecute } from "./jupiter-adapter.mts";
import { advanceManagedRecovery } from "./jupiter-recovery.mts";
import { canaryPolicy, type createCanaryReader, type readCanaryConfiguration } from "./mainnet-canary.mts";
import { decodeTransactionBase64, decodeV0Transaction, inspectV0Transaction, validateWalletSignature } from "./wire.mts";
import type { SlippageSetting } from "./slippage-settings.mts";
import { CanaryReviewFailure, exactDiagnosticAmount } from "./canary-review-diagnostics.mts";
import { d4aInvestmentPolicy, d4aManagedSaleAuthorization, isD4aAuthorization, isD4aManagedSaleAuthorization } from "./investment-execution-policy.mts";

export function createCanaryInvestment(config: NonNullable<ReturnType<typeof readCanaryConfiguration>>,
  reader: ReturnType<typeof createCanaryReader>, storage: Awaited<ReturnType<typeof openCanaryStorage>>,
  rpc: ReturnType<typeof createSolanaRpc>, execute = createManagedJupiterExecute(config.jupiterApiKey), now = Date.now) {
  const policy = config.executionPolicy ?? canaryPolicy;
  const { capabilities, authorizationFrom, authorizationUntil } = config;
  const financialCapabilities = capabilities.approval && capabilities.reservations && capabilities.signing && capabilities.execution;
  function authorized() {
    const at = now();
    if (!policy.approved || !financialCapabilities || !(authorizationFrom <= at && at < authorizationUntil)) {
      throw new Error("inactive-canary-policy");
    }
  }
  const canConfirm = () => {
    const at = now();
    return policy.approved && financialCapabilities && authorizationFrom <= at && at < authorizationUntil;
  };
  async function fresh(token: string, wallet: string, operationId: string, consent?: string) {
    const balance = await reader.balance(token, wallet);
    const owner = { userId: balance.userId, sessionId: balance.sessionId, wallet: balance.wallet };
    const reviewed = await storage.getExecutionEvidence(owner, operationId, balance, authorizationUntil, config.executionPolicy);
    if (consent !== undefined && consent !== reviewed.commitment) throw new Error("changed-canary-review");
    const original = decodeV0Transaction(reviewed.transaction);
    const wire = await inspectV0Transaction(reviewed.transaction, { feePayer: original.signers[0], signers: original.signers,
      recentBlockhash: original.message.lifetimeToken, lookupTables: new Map(reviewed.execution?.verified.settlement.lookupTables) });
    const { order } = reviewed;
    const { inspection } = order;
    const scale = mintQuantityRatio("1", balance.xstock.mint, now());
    if (wire.messageCommitment !== inspection.messageCommitment || !wire.signers.some(signer => signer === wallet) ||
        order.terms.quantityScale.numerator !== String(scale.numerator) || order.terms.quantityScale.denominator !== String(scale.denominator)) {
      throw new Error("changed-canary-evidence");
    }
    let refreshed: Awaited<ReturnType<typeof reader.revalidateExecutionOrder>> | undefined;
    if (reviewed.execution) {
      refreshed = await reader.revalidateExecutionOrder(reviewed.execution.verified, balance, wire.loadedAddresses);
    } else {
      const sponsor = "signers" in inspection ? inspection.signers : [];
      if (![2, 3].includes(wire.signers.length) || wire.signers.at(-1) !== wallet || wire.occupiedSignatureSlots[0] ||
          wire.occupiedSignatureSlots.at(-1) || sponsor.length !== wire.signers.length ||
          sponsor.some((entry, i) => entry.address !== wire.signers[i] ||
            entry.role !== (i === 0 ? "market-maker" : i === sponsor.length - 1 ? "taker" : "jupiter-gas"))) {
        throw new Error("changed-canary-signers");
      }
    }
    const abortSignal = AbortSignal.timeout(5_000);
    const valid = await rpc.isBlockhashValid(blockhash(wire.recentBlockhash), {
      commitment: "confirmed", minContextSlot: BigInt(order.inspection.blockhashSlot) as Slot,
    }).send({ abortSignal });
    const lastValid = order.inspection.providerLastValidBlockHeight;
    if (!valid.value || (lastValid !== null && (await rpc.getEpochInfo({
      commitment: "confirmed", minContextSlot: valid.context.slot,
    }).send({ abortSignal })).blockHeight > u64(lastValid)) || now() >= reviewed.deadline) {
      throw new Error("expired-canary-order");
    }
    return { ...reviewed, owner, balance, wire, refreshed };
  }

  return {
    canConfirm,
    async prepareReview(token: string, wallet: string, direction: "buy" | "sell", inputAtoms: string,
      requestSignal?: AbortSignal, slippage?: SlippageSetting) {
      if (!config.executionPolicy?.approved || !financialCapabilities) {
        // The legacy read-only review has no execution terms to bind a custom
        // tolerance to, so report the unsupported mode instead of silently
        // downgrading it to Auto.
        if (slippage?.mode === "custom") throw new CanaryReviewFailure("policy_slippage", {
          metadata: { actual: slippage.bps, limit: policy.maximumSlippageBps } });
        return reader.prepareOrder(token, wallet, direction, inputAtoms, requestSignal);
      }
      authorized();
      return reader.prepareExecutionOrder(token, wallet, direction, inputAtoms, config.executionPolicy, undefined, requestSignal, slippage);
    },
    async continueInvestment(token: string, wallet: string, fundingId: string, key: string, automatic = false) {
      authorized();
      if (!config.executionPolicy?.allowFunding) throw new Error("investment-continuation-unavailable");
      const identity = await reader.authorize(token, wallet);
      const owner = { userId: identity.userId, sessionId: identity.sessionId, wallet: config.wallet };
      const requestKey = `continue_${fundingId}_${key}`;
      let review = await storage.getReviewByRequest(owner, requestKey);
      if (!review) {
        const { remainingAtoms, ...link } = await storage.continuation(owner, fundingId, config.executionPolicy);
        const order = await reader.prepareExecutionOrder(token, wallet, "buy", remainingAtoms, config.executionPolicy, link);
        if (order.evidence.sessionId !== owner.sessionId) throw new Error("changed-canary-session");
        try { review = await storage.saveReview(order, requestKey); }
        catch (error) {
          review = await storage.getReviewByRequest(owner, requestKey);
          if (!review) throw error;
        }
      }
      if (automatic) {
        if (!canConfirm() || !config.executionPolicy.allowBoundedContinuation) throw new Error("canary-approval-disabled");
        const exact = await fresh(token, wallet, review.operationId, review.commitment);
        try {
          const approval = await storage.reserveApproved(exact.owner, review.operationId, review.commitment,
            exact.balance, authorizationUntil, config.executionPolicy, true, exact.refreshed?.simulation);
          return { ...review, ...approval, continuationApproved: approval.status === "prepared",
            presentedAt: now(), canConfirm: canConfirm() };
        } catch (error) {
          if (!(error instanceof Error) || error.message !== "investment-continuation-unauthorized") throw error;
        }
      }
      return { ...review, presentedAt: now(), canConfirm: canConfirm() };
    },
    async cancelInvestment(token: string, wallet: string, fundingId: string) {
      const identity = await reader.authorize(token, wallet);
      return storage.cancelContinuation({ userId: identity.userId, wallet: config.wallet }, fundingId);
    },
    async approve(token: string, wallet: string, id: string, commitment: string) {
      authorized();
      if (!capabilities.approval || !capabilities.reservations) throw new Error("canary-approval-disabled");
      const review = await fresh(token, wallet, id, commitment);
      const managedSale = review.order.terms.direction === "sell" &&
        review.execution?.verified.settlement.managed !== undefined;
      if (config.executionPolicy?.version === d4aInvestmentPolicy.version && managedSale) {
        // Durable consent must still be the versioned D4-A amendment even when
        // the frozen review's own payload was valid.
        if (!isD4aAuthorization(review.authorization)) throw new CanaryReviewFailure("policy_authorization");
        if (!isD4aManagedSaleAuthorization(review.managedSaleAuthorization)) {
          throw new CanaryReviewFailure("policy_managed_sale_authorization", { metadata: {
            limit: exactDiagnosticAmount(d4aManagedSaleAuthorization.maximumQuotedOutputAtoms) } });
        }
        // The refreshed pre-approval simulation is authoritative: an earlier
        // review simulation within the cap cannot authorize a new above-cap one.
        const cap = u64(d4aManagedSaleAuthorization.maximumQuotedOutputAtoms);
        const refreshedOutput = review.refreshed?.simulation.outputCreditAtoms;
        if (refreshedOutput !== null && refreshedOutput !== undefined && u64(refreshedOutput) > cap) {
          throw new CanaryReviewFailure("policy_sale_output_quoted", { metadata: {
            actual: exactDiagnosticAmount(refreshedOutput), limit: exactDiagnosticAmount(cap) } });
        }
      }
      return storage.reserveApproved(review.owner, id, commitment, review.balance, authorizationUntil, config.executionPolicy,
        false, review.refreshed?.simulation);
    },
    async startSigning(token: string, wallet: string, id: string) {
      authorized();
      if (!capabilities.signing) throw new Error("canary-signing-disabled");
      const review = await fresh(token, wallet, id);
      await storage.startSigning(review.owner, id, review.commitment);
      const { wire } = review;
      return { transaction: review.transaction, expiresAt: review.deadline, messageCommitment: wire.messageCommitment,
        expected: { feePayer: wire.feePayer, recentBlockhash: wire.recentBlockhash, signers: wire.signers },
        lookupTables: review.execution?.verified.settlement.lookupTables };
    },
    async submit(token: string, wallet: string, id: string, signedTransaction: string) {
      authorized();
      if (!capabilities.execution) throw new Error("canary-execution-disabled");
      const review = await fresh(token, wallet, id);
      const slots = await validateWalletSignature(decodeTransactionBase64(review.transaction),
        decodeTransactionBase64(signedTransaction), wallet);
      if (now() >= review.deadline) throw new Error("expired-canary-order");
      const claim = await storage.claimSubmission(review.owner, id, review.commitment, slots);
      if (now() >= claim.expiresAt) return { status: "pending" as const };
      const outcome = await execute({ requestId: claim.providerRequestId, signedTransaction,
        lastValidBlockHeight: review.order.inspection.providerLastValidBlockHeight, inputAtoms: claim.inputAtoms,
        outputAtoms: claim.outputAtoms,
        ...(review.execution?.verified.settlement.managed ? { minimumOutputAtoms: claim.minimumOutputAtoms } : {}) });
      await storage.recordOutcome(id, claim.attemptId, outcome);
      return { status: "pending" as const };
    },
    async reconcile(token: string, wallet: string, id: string) {
      const identity = await reader.authorize(token, wallet);
      const owner = { userId: identity.userId, wallet: config.wallet };
      const row = await storage.operation(owner, id);
      // Recovery revalidates the authorization provenance carried by the
      // durable approval before trusting its settlement commitment.
      if (row.payload.order?.policy === d4aInvestmentPolicy.version) {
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
          wasPending: row.status === "pending",
          settledAt: status === "finalized" ? settlement?.blockTimeMs : undefined,
          submittedAt: row.submission_at_ms == null ? null : Number(row.submission_at_ms),
          summary: leg.kind === "funding" || !row.payload.terms.display ? undefined : {
            direction: terms.direction, input: row.payload.terms.display.input, output: row.payload.terms.display.output,
          }, declined: leg.kind === "funding" && settlement?.partial === true,
          uncertain: status === "pending" && (recovery || row.provider_kind === null || row.provider_kind === "ambiguous"),
          expiredUnsubmitted,
          canResumeSigning: status === "prepared" && canConfirm() && row.session_id === identity.sessionId,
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
}
