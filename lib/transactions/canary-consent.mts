import type { SlippageSetting } from "./slippage-settings.mts";
import { normalizeSlippageSetting } from "./slippage-settings.mts";
import { canonicalDigest } from "./reconciliation.mts";

/**
 * One canonical approval projection shared by reservation, signing, dispatch,
 * recovery and terminal settlement. Every durable financial boundary derives
 * this projection from the frozen review plus the persisted intent and compares
 * it with the trusted approval seal. No boundary may trust a caller-supplied
 * hash or a mutable approval JSON field on its own.
 */
export const approvalProjectionVersion = "canary-approval-projection-v2";

export type ApprovalTerms = {
  direction: "buy" | "sell";
  inputMint: string;
  outputMint: string;
  inputAtoms: string;
  expectedOutputAtoms: string;
  minimumOutputAtoms: string;
  slippage?: SlippageSetting;
  authorization?: string;
  managedSaleAuthorization?: string;
  policy: string;
  policyCommitment?: string;
  providerRequestId: string;
  messageCommitment: string;
  costs?: { userPayableAdditionalLamports?: string; tradingRateBps?: number };
  parent?: unknown;
  leg?: unknown;
  signers?: readonly string[];
};

export type ApprovalProjectionInput = {
  environment: string;
  reviewId: string;
  reviewCommitment: string;
  intentId: string;
  userId: string;
  sessionId: string;
  wallet: string;
  network: string;
  terms: ApprovalTerms;
  origin: unknown;
  effectCommitment: string;
  cpiCommitment: string;
  expiresAt: number;
  transactionCommitment: string;
  bounds: unknown;
  /** Independently refreshed simulation evidence, when one was observed. */
  simulation?: RefreshedSimulation | null;
};

function normalizedSimulation(simulation: RefreshedSimulation) {
  return {
    messageCommitment: String(simulation.messageCommitment),
    transactionCommitment: String(simulation.transactionCommitment),
    balanceEffectCommitment: String(simulation.balanceEffectCommitment),
    cpiCommitment: String(simulation.cpiCommitment),
    inputDebitAtoms: String(simulation.inputDebitAtoms),
    outputCreditAtoms: String(simulation.outputCreditAtoms),
    minimumOutputAtoms: String(simulation.minimumOutputAtoms),
    slot: String(simulation.slot),
    observedAt: Number(simulation.observedAt),
    costs: {
      feeLamports: String(simulation.costs?.feeLamports ?? ""),
      rentLamports: String(simulation.costs?.rentLamports ?? ""),
      userPayableAdditionalLamports: String(simulation.costs?.userPayableAdditionalLamports ?? ""),
      tradingRateBps: Number(simulation.costs?.tradingRateBps),
    },
  };
}

/**
 * Normalize every consent field to a JSON primitive. jsonb does not preserve
 * object key order, so the projection is compared through its canonical digest
 * rather than through raw JSON.
 */
export function approvalProjection(input: ApprovalProjectionInput) {
  const { terms } = input;
  return {
    version: approvalProjectionVersion,
    environment: input.environment,
    reviewId: input.reviewId,
    reviewCommitment: input.reviewCommitment,
    intentId: input.intentId,
    userId: input.userId,
    sessionId: input.sessionId,
    wallet: input.wallet,
    network: input.network,
    origin: input.origin ?? null,
    direction: terms.direction,
    inputMint: terms.inputMint,
    outputMint: terms.outputMint,
    inputAtoms: terms.inputAtoms,
    expectedOutputAtoms: terms.expectedOutputAtoms,
    minimumOutputAtoms: terms.minimumOutputAtoms,
    slippage: normalizeSlippageSetting(terms.slippage),
    authorization: terms.authorization ?? null,
    managedSaleAuthorization: terms.managedSaleAuthorization ?? null,
    policy: terms.policy,
    policyCommitment: terms.policyCommitment ?? null,
    providerRequestId: terms.providerRequestId,
    messageCommitment: terms.messageCommitment,
    effectCommitment: input.effectCommitment,
    cpiCommitment: input.cpiCommitment,
    expiresAt: input.expiresAt,
    transactionCommitment: input.transactionCommitment,
    costs: {
      userPayableAdditionalLamports: terms.costs?.userPayableAdditionalLamports ?? "0",
      tradingRateBps: terms.costs?.tradingRateBps ?? 0,
    },
    parent: terms.parent ?? null,
    leg: terms.leg ?? null,
    signers: [...(terms.signers ?? [])],
    bounds: input.bounds ?? null,
    simulation: input.simulation ? normalizedSimulation(input.simulation) : null,
  };
}

export function approvalProjectionCommitment(input: ApprovalProjectionInput): string {
  return canonicalDigest(approvalProjection(input));
}

export type ApprovalSeal = {
  review_id: string;
  intent_id: string;
  commitment: string;
  projection_commitment: string;
  authorization: string | null;
  managed_sale_authorization: string | null;
  policy_commitment: string | null;
  message_commitment: string;
  effect_commitment: string;
  sealed_at_ms?: string | number | null;
  /** The append-only projection, including any bound refreshed simulation. */
  projection?: unknown;
};

const atomsPattern = /^\d+$/u;
function atoms(value: unknown): bigint | null {
  return typeof value === "string" && atomsPattern.test(value) ? BigInt(value) : null;
}

/**
 * Reconcile the refreshed simulation's costs with the reviewed consent.
 * Network fee and rent are observed from the simulation; the user-payable and
 * trading-rate figures must match the reviewed terms exactly. Callers with a
 * policy also bound each observed value against the authorized limits.
 */
export function reconcileRefreshedCosts(input: ApprovalProjectionInput, simulation: RefreshedSimulation): void {
  const fee = atoms(simulation.costs?.feeLamports);
  const rent = atoms(simulation.costs?.rentLamports);
  if (fee === null || rent === null ||
      simulation.costs.userPayableAdditionalLamports !== (input.terms.costs?.userPayableAdditionalLamports ?? "0") ||
      simulation.costs.tradingRateBps !== (input.terms.costs?.tradingRateBps ?? 0)) {
    throw new Error("changed-canary-simulation-costs");
  }
}

/**
 * Verify independently refreshed simulation evidence against the reviewed
 * consent. Transaction identity, exact debit, minimum credit, positive output,
 * costs and freshness metadata must all match. The slot is an observation
 * marker, not a clock, so freshness is bounded by the approved expiry.
 */
export function verifyRefreshedSimulation(input: ApprovalProjectionInput, simulation: RefreshedSimulation,
  sealedAt = input.expiresAt): void {
  if (!simulation || typeof simulation !== "object" ||
      simulation.messageCommitment !== input.terms.messageCommitment ||
      simulation.transactionCommitment !== input.transactionCommitment ||
      simulation.balanceEffectCommitment !== input.effectCommitment ||
      simulation.cpiCommitment !== input.cpiCommitment) {
    throw new Error("changed-canary-simulation");
  }
  const debit = atoms(simulation.inputDebitAtoms);
  const credit = atoms(simulation.outputCreditAtoms);
  const minimum = atoms(simulation.minimumOutputAtoms);
  if (!atomsPattern.test(simulation.slot) || !Number.isSafeInteger(simulation.observedAt) ||
      simulation.observedAt < 0 || simulation.observedAt > input.expiresAt ||
      simulation.observedAt > sealedAt) {
    throw new Error("stale-canary-simulation");
  }
  if (debit === null || credit === null || minimum === null ||
      simulation.inputDebitAtoms !== input.terms.inputAtoms ||
      minimum < BigInt(input.terms.minimumOutputAtoms) ||
      credit <= BigInt(0) || credit < minimum || credit < BigInt(input.terms.minimumOutputAtoms)) {
    throw new Error("altered-canary-simulation");
  }
  if (atoms(simulation.costs?.feeLamports) === null || atoms(simulation.costs?.rentLamports) === null ||
      atoms(simulation.costs?.userPayableAdditionalLamports) === null) {
    throw new Error("changed-canary-simulation-costs");
  }
  reconcileRefreshedCosts(input, simulation);
}

/** Compare a recomputed projection with the immutable seal row. */
export function verifyApprovalSeal(input: ApprovalProjectionInput, seal: ApprovalSeal | undefined): void {
  if (!seal) throw new Error("canary-approval-seal-required");
  const stored = seal.projection && typeof seal.projection === "object"
    ? (seal.projection as { simulation?: unknown }).simulation : undefined;
  // Boundaries that do not re-run the simulation read the sealed evidence
  // back from the append-only projection; the approval boundary supplies it
  // explicitly so a missing or different observation cannot be substituted.
  const simulation = input.simulation !== undefined ? input.simulation :
    stored === undefined || stored === null ? null : stored as RefreshedSimulation;
  if (simulation !== null) verifyRefreshedSimulation({ ...input, simulation }, simulation,
    seal.sealed_at_ms == null ? input.expiresAt : Number(seal.sealed_at_ms));
  if (seal.review_id !== input.reviewId || seal.intent_id !== input.intentId ||
      seal.commitment !== input.reviewCommitment ||
      seal.message_commitment !== input.terms.messageCommitment ||
      seal.effect_commitment !== input.effectCommitment ||
      seal.authorization !== (input.terms.authorization ?? null) ||
      seal.managed_sale_authorization !== (input.terms.managedSaleAuthorization ?? null) ||
      seal.policy_commitment !== (input.terms.policyCommitment ?? null) ||
      seal.projection_commitment !== approvalProjectionCommitment({ ...input, simulation })) {
    throw new Error("changed-canary-approval");
  }
}

export type LegacyProvenance = {
  operation_id: string;
  original_review_commitment: string;
  original_approval_commitment: string;
  original_intent_hash: string;
  original_checkpoint: unknown;
  checkpoint_commitment: string | null;
  checkpoint_revision: number | null;
  original_snapshot: LegacySnapshot;
  snapshot_commitment: string;
  writer_revision: string;
  source_digest: string;
};

/**
 * Legacy provenance authenticates history only. It never authorizes a new
 * reservation, signature or dispatch, and a modern row can never become legacy
 * by dropping a marker.
 */
export function verifyLegacyProvenance(record: {
  operationId: string; reviewCommitment?: string; approvalCommitment?: string | null; payloadHash?: string;
}, provenance: LegacyProvenance | undefined): void {
  if (!provenance) throw new Error("canary-legacy-provenance-required");
  if (provenance.operation_id !== record.operationId ||
      (record.reviewCommitment !== undefined && provenance.original_review_commitment !== record.reviewCommitment) ||
      (record.payloadHash !== undefined && provenance.original_intent_hash !== record.payloadHash) ||
      (record.approvalCommitment !== undefined && record.approvalCommitment !== null &&
        provenance.original_approval_commitment !== record.approvalCommitment)) {
    throw new Error("unauthenticated-legacy-operation");
  }
}

export type RefreshedSimulation = {
  messageCommitment: string;
  transactionCommitment: string;
  balanceEffectCommitment: string;
  cpiCommitment: string;
  inputDebitAtoms: string;
  outputCreditAtoms: string;
  minimumOutputAtoms: string;
  slot: string;
  observedAt: number;
  costs: {
    feeLamports: string;
    rentLamports: string;
    userPayableAdditionalLamports: string;
    tradingRateBps: number;
  };
};

export type LegacySnapshot = {
  version: "canary-legacy-snapshot-v1";
  review: Record<string, unknown>;
  intent: Record<string, unknown>;
};

export function legacySnapshot(review: Record<string, unknown>, intent: Record<string, unknown>): LegacySnapshot {
  return { version: "canary-legacy-snapshot-v1", review, intent };
}
