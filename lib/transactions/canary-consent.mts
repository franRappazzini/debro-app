import type { SlippageSetting } from "./slippage-settings.mts";
import { normalizeSlippageSetting } from "./slippage-settings.mts";
import { canonicalDigest } from "./reconciliation.mts";
import type { ManagedEffects } from "./jupiter-managed-swap.mts";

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
  /** Verified managed ExactIn fee authorization, when the operation carries one. */
  fee?: RefreshedManagedFee;
  /** Effective authorized minimum for a managed ExactIn operation. */
  managedMinimumOutputAtoms?: string;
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
  /** Settlement profile from the frozen review, never the observation. */
  reviewedManaged?: ManagedEffects;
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
    // Historical fixed-output seals have no managed evidence and must keep
    // their exact projection.
    ...(simulation.managed ? { managed: normalizedManagedSimulation(simulation.managed) } : {}),
  };
}

function normalizedManagedSimulation(managed: RefreshedManagedSimulation) {
  return {
    inputAtoms: String(managed.inputAtoms),
    grossOutputAtoms: String(managed.grossOutputAtoms),
    platformFeeAtoms: String(managed.platformFeeAtoms),
    effectiveMinimumOutputAtoms: String(managed.effectiveMinimumOutputAtoms),
    instructionMinimumOutputAtoms: String(managed.instructionMinimumOutputAtoms),
    providerMinimumOutputAtoms: String(managed.providerMinimumOutputAtoms),
    fee: {
      rateBps: Number(managed.fee.rateBps),
      platformRateBps: Number(managed.fee.platformRateBps),
      mint: String(managed.fee.mint),
      tokenProgram: String(managed.fee.tokenProgram),
      destination: managed.fee.destination === null ? null : String(managed.fee.destination),
      instructionRateBps: Number(managed.fee.instructionRateBps),
    },
    inputAccount: String(managed.inputAccount),
    outputAccount: String(managed.outputAccount),
    taker: String(managed.taker),
    feeDestination: managed.feeDestination === null ? null : String(managed.feeDestination),
    routeIndex: Number(managed.routeIndex),
    setupIndex: Number(managed.setupIndex),
    setupPayer: managed.setupPayer === null ? null : String(managed.setupPayer),
    rentLamports: String(managed.rentLamports),
    size: Number(managed.size),
    feeLamports: String(managed.feeLamports),
    cpiCommitment: String(managed.cpiCommitment),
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
    // Absent for historical seals so their canonical projection is unchanged.
    ...(terms.fee === undefined ? {} : { fee: terms.fee }),
    ...(terms.managedMinimumOutputAtoms === undefined ? {} : { managedMinimumOutputAtoms: terms.managedMinimumOutputAtoms }),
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
      simulation.transactionCommitment !== input.transactionCommitment) {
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
  const reviewedMinimum = BigInt(input.terms.minimumOutputAtoms);
  if (debit === null || credit === null || minimum === null ||
      simulation.inputDebitAtoms !== input.terms.inputAtoms ||
      minimum < reviewedMinimum ||
      credit <= BigInt(0) || credit < minimum || credit < reviewedMinimum) {
    throw new Error("altered-canary-simulation");
  }
  if (atoms(simulation.costs?.feeLamports) === null || atoms(simulation.costs?.rentLamports) === null ||
      atoms(simulation.costs?.userPayableAdditionalLamports) === null) {
    throw new Error("changed-canary-simulation-costs");
  }
  const reviewed = input.reviewedManaged;
  if (!reviewed?.terms.fee) {
    if (simulation.managed !== undefined) throw new Error("changed-canary-simulation-profile");
    // Fixed-output profiles keep the exact effect and CPI identity contract.
    if (simulation.balanceEffectCommitment !== input.effectCommitment ||
        simulation.cpiCommitment !== input.cpiCommitment) throw new Error("changed-canary-simulation");
  } else {
    if (!simulation.managed) throw new Error("changed-canary-simulation-profile");
    verifyManagedSimulation(input, simulation, simulation.managed);
  }
  reconcileRefreshedCosts(input, simulation);
}

/**
 * A managed ExactIn refreshed observation may legitimately change gross
 * output, fee amount and net output with liquidity. Its immutable identity,
 * exact debit, effective floor, fee authorization and account bindings must
 * still match the reviewed consent; its CPI commitment is preserved as the
 * actual observation instead of being compared with the earlier one.
 */
function verifyManagedSimulation(input: ApprovalProjectionInput, simulation: RefreshedSimulation,
  managed: RefreshedManagedSimulation): void {
  const fee = managed.fee;
  const authorized = input.terms.fee;
  const reviewed = input.reviewedManaged;
  const gross = atoms(managed.grossOutputAtoms);
  const platformFee = atoms(managed.platformFeeAtoms);
  const credit = atoms(simulation.outputCreditAtoms);
  const effective = atoms(managed.effectiveMinimumOutputAtoms);
  const instruction = atoms(managed.instructionMinimumOutputAtoms);
  const provider = atoms(managed.providerMinimumOutputAtoms);
  if (!reviewed?.terms.fee || !authorized ||
      canonicalDigest(authorized) !== canonicalDigest(reviewed.terms.fee) ||
      canonicalDigest(fee) !== canonicalDigest(reviewed.terms.fee) ||
      managed.inputAccount !== reviewed.terms.input.ata || managed.outputAccount !== reviewed.terms.output.ata ||
      managed.taker !== reviewed.terms.taker || managed.routeIndex !== reviewed.plan.routeIndex ||
      managed.setupIndex !== reviewed.plan.setupIndex || managed.setupPayer !== reviewed.plan.setupPayer ||
      managed.rentLamports !== reviewed.rentLamports || managed.size !== reviewed.size ||
      managed.feeLamports !== reviewed.feeLamports ||
      managed.instructionMinimumOutputAtoms !== reviewed.plan.minimumOutputAtoms ||
      managed.providerMinimumOutputAtoms !== reviewed.terms.minimumOutputAtoms ||
      managed.effectiveMinimumOutputAtoms !== reviewed.terms.effectiveMinimumOutputAtoms ||
      managed.inputAtoms !== input.terms.inputAtoms ||
      provider === null || provider > BigInt(input.terms.minimumOutputAtoms) ||
      effective === null || instruction === null ||
      effective < instruction || effective < provider ||
      effective < BigInt(input.terms.minimumOutputAtoms) ||
      (input.terms.managedMinimumOutputAtoms !== undefined &&
        effective < BigInt(input.terms.managedMinimumOutputAtoms)) ||
      managed.effectiveMinimumOutputAtoms !== simulation.minimumOutputAtoms ||
      managed.cpiCommitment !== simulation.cpiCommitment ||
      managed.feeLamports !== simulation.costs.feeLamports ||
      managed.inputAccount.length === 0 || managed.outputAccount.length === 0 ||
      managed.taker.length === 0) {
    throw new Error("altered-canary-simulation");
  }
  if (gross === null || platformFee === null || credit === null) throw new Error("altered-canary-simulation");
  if (credit + platformFee !== gross ||
      credit < effective ||
      platformFee > gross * BigInt(fee.platformRateBps) / BigInt(10_000) ||
      fee.platformRateBps > fee.rateBps ||
      fee.destination !== managed.feeDestination ||
      (platformFee > BigInt(0) && fee.destination === null)) {
    throw new Error("altered-canary-simulation");
  }
  if (authorized !== undefined &&
      (fee.rateBps !== authorized.rateBps || fee.platformRateBps !== authorized.platformRateBps ||
        fee.mint !== authorized.mint || fee.tokenProgram !== authorized.tokenProgram ||
        fee.destination !== authorized.destination ||
        fee.instructionRateBps !== authorized.instructionRateBps)) {
    throw new Error("changed-canary-simulation-fee");
  }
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

export type RefreshedManagedFee = {
  rateBps: number; platformRateBps: number; mint: string; tokenProgram: string;
  destination: string | null; instructionRateBps: number;
};

export type RefreshedManagedSimulation = {
  inputAtoms: string;
  grossOutputAtoms: string;
  platformFeeAtoms: string;
  effectiveMinimumOutputAtoms: string;
  instructionMinimumOutputAtoms: string;
  providerMinimumOutputAtoms: string;
  fee: RefreshedManagedFee;
  inputAccount: string;
  outputAccount: string;
  taker: string;
  feeDestination: string | null;
  routeIndex: number;
  setupIndex: number;
  setupPayer: string | null;
  rentLamports: string;
  size: number;
  feeLamports: string;
  cpiCommitment: string;
};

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
  /** Present only for managed ExactIn observations. */
  managed?: RefreshedManagedSimulation;
};

export type LegacySnapshot = {
  version: "canary-legacy-snapshot-v1";
  review: Record<string, unknown>;
  intent: Record<string, unknown>;
};

export function legacySnapshot(review: Record<string, unknown>, intent: Record<string, unknown>): LegacySnapshot {
  return { version: "canary-legacy-snapshot-v1", review, intent };
}
