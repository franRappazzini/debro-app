import { randomUUID } from "node:crypto";
import type { Slot } from "@solana/kit";
import type { Sql, TransactionSql } from "postgres";
import { walletNetworks } from "../portfolio/networks.mts";
import { integer, u64 } from "./amounts.mts";
import { type RecoveryProgress, type RecoveryTarget, initialRecoveryProgress } from "./jupiter-recovery.mts";
import { canaryPolicy, liveCanaryProfile, type CanaryOrder, type CanaryBalance, type GeneralCanaryOrder } from "./mainnet-canary.mts";
import { checkExecutionOrder, withinInvestmentAuthorization, authorizeSlippage, d4aAuthorization, d4aInvestmentPolicy,
  d4aManagedSaleAuthorization, isD4aAuthorization, isD4aManagedSaleAuthorization, type ExecutionAuthorization,
  type ParentInvestmentAuthorization, type InvestmentExecutionPolicy } from "./investment-execution-policy.mts";
import type { IntentStatus } from "./intent.mts";
import type { ExecuteResult } from "./jupiter-adapter.mts";
import { decodeV0Transaction, verifyClaimedSignatures } from "./wire.mts";
import { canonicalDigest, digest } from "./reconciliation.mts";
import { CanaryReviewFailure, exactDiagnosticAmount, type CanaryReviewDiagnostic } from "./canary-review-diagnostics.mts";
import { automaticSlippage, normalizeSlippageSetting, slippageCeilingBps, type SlippageSetting } from "./slippage-settings.mts";
import { approvalProjection, approvalProjectionCommitment, verifyApprovalSeal, verifyLegacyProvenance,
  type ApprovalSeal, type LegacyProvenance, type RefreshedSimulation } from "./canary-consent.mts";

const environment = "gecko-mainnet";
type JSONValue = Parameters<Sql["json"]>[0];

export async function assertCanarySchema(sql: Sql | TransactionSql, financial: boolean) {
  const [schema] = await sql`
    SELECT EXISTS (
      SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('debro_transactions.canary_one_unresolved')
        AND indisvalid AND indisunique
    ) AS ready, EXISTS (
      SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('debro_transactions.canary_one_dispatchable_continuation')
        AND indisvalid AND indisunique
    ) AND EXISTS (
      SELECT 1 FROM pg_constraint WHERE conrelid = to_regclass('debro_transactions.intents')
        AND conname = 'known_or_managed_submission' AND convalidated
        AND pg_get_constraintdef(oid) LIKE '%managed-swap-v0%'
    ) AS general_ready,
    (SELECT has_table_privilege(oid, 'SELECT') AND has_table_privilege(oid, 'INSERT') AND has_table_privilege(oid, 'UPDATE')
      FROM pg_class WHERE oid = to_regclass('debro_transactions.jupiter_main_quota')) AS quota_ready
  `;
  if (!schema?.ready || (financial && !schema.general_ready)) throw new Error("canary-journal-migration-required");
  if (!schema.quota_ready) throw new Error("canary-quota-migration-or-grants-required");
  const [consent] = await sql`
    SELECT
      EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('debro_transactions.canary_reviews')
        AND attname = 'format' AND NOT attisdropped) AS format_ready,
      to_regclass('debro_transactions.canary_approval_seals') IS NOT NULL
        AND to_regclass('debro_transactions.canary_legacy_provenance') IS NOT NULL
        AND to_regclass('debro_transactions.canary_finalized_receipts') IS NOT NULL AS tables_ready,
      -- The runtime must never be the owner (directly or through a reachable
      -- role) and must never be a superuser. Owning the table would bypass
      -- every append-only trigger.
      (SELECT current_setting('is_superuser') <> 'on'
          AND c.relowner <> (SELECT oid FROM pg_roles WHERE rolname = current_user)
          AND NOT pg_has_role(current_user, c.relowner, 'MEMBER')
          AND has_table_privilege(current_user, c.oid, 'SELECT') AND has_table_privilege(current_user, c.oid, 'INSERT')
          AND NOT has_table_privilege(current_user, c.oid, 'UPDATE') AND NOT has_table_privilege(current_user, c.oid, 'DELETE')
          AND NOT has_table_privilege(current_user, c.oid, 'TRUNCATE') AND NOT has_table_privilege(current_user, c.oid, 'REFERENCES')
          AND NOT has_table_privilege(current_user, c.oid, 'TRIGGER')
          AND NOT EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
            AND (has_column_privilege(current_user, c.oid, a.attnum, 'UPDATE')
              OR has_column_privilege(current_user, c.oid, a.attnum, 'REFERENCES')))
        FROM pg_class c WHERE c.oid = to_regclass('debro_transactions.canary_approval_seals')) AS seals_ready,
      (SELECT current_setting('is_superuser') <> 'on'
          AND c.relowner <> (SELECT oid FROM pg_roles WHERE rolname = current_user)
          AND NOT pg_has_role(current_user, c.relowner, 'MEMBER')
          AND has_table_privilege(current_user, c.oid, 'SELECT') AND NOT has_table_privilege(current_user, c.oid, 'INSERT')
          AND NOT has_table_privilege(current_user, c.oid, 'UPDATE') AND NOT has_table_privilege(current_user, c.oid, 'DELETE')
          AND NOT has_table_privilege(current_user, c.oid, 'TRUNCATE') AND NOT has_table_privilege(current_user, c.oid, 'REFERENCES')
          AND NOT has_table_privilege(current_user, c.oid, 'TRIGGER')
          AND NOT EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
            AND (has_column_privilege(current_user, c.oid, a.attnum, 'INSERT')
              OR has_column_privilege(current_user, c.oid, a.attnum, 'UPDATE')
              OR has_column_privilege(current_user, c.oid, a.attnum, 'REFERENCES')))
        FROM pg_class c WHERE c.oid = to_regclass('debro_transactions.canary_legacy_provenance')) AS legacy_ready,
      (SELECT current_setting('is_superuser') <> 'on'
          AND c.relowner <> (SELECT oid FROM pg_roles WHERE rolname = current_user)
          AND NOT pg_has_role(current_user, c.relowner, 'MEMBER')
          AND has_table_privilege(current_user, c.oid, 'SELECT') AND has_table_privilege(current_user, c.oid, 'INSERT')
          AND NOT has_table_privilege(current_user, c.oid, 'UPDATE') AND NOT has_table_privilege(current_user, c.oid, 'DELETE')
          AND NOT has_table_privilege(current_user, c.oid, 'TRUNCATE') AND NOT has_table_privilege(current_user, c.oid, 'REFERENCES')
          AND NOT has_table_privilege(current_user, c.oid, 'TRIGGER')
          AND NOT EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
            AND (has_column_privilege(current_user, c.oid, a.attnum, 'UPDATE')
              OR has_column_privilege(current_user, c.oid, a.attnum, 'REFERENCES')))
        FROM pg_class c WHERE c.oid = to_regclass('debro_transactions.canary_finalized_receipts')) AS receipts_ready,
      (SELECT current_setting('is_superuser') <> 'on'
          AND c.relowner <> (SELECT oid FROM pg_roles WHERE rolname = current_user)
          AND NOT pg_has_role(current_user, c.relowner, 'MEMBER')
          AND has_table_privilege(current_user, c.oid, 'SELECT') AND has_table_privilege(current_user, c.oid, 'INSERT')
          AND NOT has_table_privilege(current_user, c.oid, 'UPDATE') AND NOT has_table_privilege(current_user, c.oid, 'DELETE')
          AND NOT has_table_privilege(current_user, c.oid, 'TRUNCATE')
          AND NOT has_table_privilege(current_user, c.oid, 'REFERENCES')
          AND NOT has_table_privilege(current_user, c.oid, 'TRIGGER')
          AND NOT EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
            AND (has_column_privilege(current_user, c.oid, a.attnum, 'UPDATE')
              OR has_column_privilege(current_user, c.oid, a.attnum, 'REFERENCES')))
        FROM pg_class c WHERE c.oid = to_regclass('debro_transactions.canary_reviews')) AS reviews_ready,
      (SELECT count(*) = 5 FROM pg_trigger
        WHERE tgrelid IN (to_regclass('debro_transactions.canary_approval_seals'), to_regclass('debro_transactions.canary_legacy_provenance'),
            to_regclass('debro_transactions.canary_finalized_receipts'), to_regclass('debro_transactions.intents'))
          AND tgname IN ('canary_approval_seals_append_only', 'canary_legacy_provenance_append_only',
            'canary_finalized_receipts_append_only', 'canary_intent_consent_provenance', 'canary_intent_finalized_receipt')
          AND tgenabled = 'O') AND
      (SELECT count(*) = 3 FROM pg_trigger
        WHERE tgrelid IN (to_regclass('debro_transactions.canary_approval_seals'), to_regclass('debro_transactions.canary_legacy_provenance'),
            to_regclass('debro_transactions.canary_finalized_receipts'))
          AND tgname IN ('canary_approval_seals_no_truncate', 'canary_legacy_provenance_no_truncate',
            'canary_finalized_receipts_no_truncate') AND tgenabled = 'O') AS invariants_ready
  `;
  if (!consent?.format_ready || !consent.tables_ready || !consent.invariants_ready) throw new Error("canary-journal-migration-required");
  if (!consent.legacy_ready || !consent.reviews_ready || (financial && (!consent.seals_ready || !consent.receipts_ready))) {
    throw new Error("canary-consent-grants-required");
  }
}

/** The operator enrolls a dedicated database once. No implicit connection or enrollment. */
export async function openCanaryStorage(sql: Sql, privyAppId: string, now = Date.now) {
  const [enrolled] = await sql`
    SELECT id FROM debro_transactions.canary_environment
    WHERE id = ${environment} AND genesis = ${walletNetworks.mainnet.genesis} AND privy_app_id = ${privyAppId}
  `;
  if (!enrolled) throw new Error("unverified-canary-database");
  type Owner = Pick<CanaryOrder["evidence"], "userId" | "sessionId" | "wallet">;
  type StoredReview = {
    id: string; wallet: string; commitment: string; expires_at_ms: string; format: "current-v2" | "legacy";
    attempts?: readonly unknown[] | null;
    payload: { order: OrderEvidence; terms: { direction: "buy" | "sell"; assetId: string; inputAtoms: string; outputAtoms: string; minimumOutputAtoms: string;
      expiresAt: number; display: CanaryOrder["display"]; eligibleForExecution: false }; providerRequestId: string; transaction: string;
      commitmentVersion?: number; slippage?: SlippageSetting; authorization?: string; managedSaleAuthorization?: string;
      priceImpactPercent?: number; execution?: GeneralCanaryOrder["execution"] };
  };
  type OrderEvidence = Pick<CanaryOrder | GeneralCanaryOrder, "terms" | "spendAccount" | "profile" | "policy" | "inspection">;
  type Journal = { id: string; status: IntentStatus; reservation: string; signature: string | null;
    signer_slots: (string | null)[] | null; message_commitment: string;
    direction: "buy" | "sell"; input_atoms: string; output_atoms: string; commitment: string;
    reconciliation: { inputDebitAtoms?: string; outputCreditAtoms?: string; partial?: boolean; slot?: string; blockTimeMs?: number; userNetworkLamports?: string; userSetupLamports?: string } | null;
    leg: GeneralCanaryOrder["execution"]["leg"] | null; submission_at_ms?: string | null; attempt_id: string | null; parent: ParentInvestmentAuthorization | null; session_id: string; user_native_atoms: string | null };
  const isoDay = (time: number) => new Date(time).toISOString().slice(0, 10);
  async function legacyProvenance(operationId: string, query: Sql | TransactionSql = sql) {
    const [row] = await query<LegacyProvenance[]>`
      SELECT operation_id, original_review_commitment, original_approval_commitment, original_intent_hash,
        original_checkpoint, writer_revision, source_digest
      FROM debro_transactions.canary_legacy_provenance
      WHERE environment = ${environment} AND operation_id = ${operationId}
    `;
    return row;
  }
  async function approvalSeal(query: Sql | TransactionSql, reviewId: string) {
    const [row] = await query<ApprovalSeal[]>`
      SELECT review_id, intent_id, commitment, projection_commitment, authorization_revision AS authorization,
        managed_sale_authorization, policy_commitment, message_commitment, effect_commitment, sealed_at_ms, projection
      FROM debro_transactions.canary_approval_seals
      WHERE environment = ${environment} AND review_id = ${reviewId}
    `;
    return row;
  }
  async function loadReview(owner: Owner, operationId: string, query: Sql | TransactionSql = sql) {
    const [review] = await query<StoredReview[]>`
      SELECT id, wallet, expires_at_ms, commitment, payload, format, attempts FROM debro_transactions.canary_reviews
      WHERE id = ${operationId} AND environment = ${environment} AND user_id = ${owner.userId}
        AND session_id = ${owner.sessionId} AND wallet = ${owner.wallet}
    `;
    if (!review) throw new Error("unavailable-canary-review");
    if (review.format === "legacy") {
      // Genuine history is authenticated by the Owner-written provenance only.
      // It can never be inferred from a missing marker or a modern row's shape.
      verifyLegacyProvenance({ operationId: review.id, reviewCommitment: review.commitment },
        await legacyProvenance(review.id, query));
    } else if (review.commitment !== canonicalDigest({ reviewId: review.id, payload: review.payload })) {
      // Current consent always binds its review ID canonically. A row whose
      // format marker or payload was changed fails closed here.
      throw new Error("changed-canary-review");
    }
    return review;
  }
  function currentReview(review: StoredReview) {
    if (review.format !== "current-v2") throw new Error("legacy-review-not-authorizing");
    return review;
  }
  function projectionInput(review: StoredReview, intentId: string, terms: Record<string, unknown>, origin: unknown,
    effectCommitment: string, cpiCommitment: string, expiresAt: number, bounds: unknown,
    simulation?: RefreshedSimulation | null) {
    return {
      environment, reviewId: review.id, reviewCommitment: review.commitment, intentId,
      userId: String(terms.userId ?? ""), sessionId: String(terms.sessionId ?? ""), wallet: String(terms.wallet ?? ""),
      network: String(terms.network ?? "mainnet"),
      terms: terms as Parameters<typeof approvalProjectionCommitment>[0]["terms"],
      origin, effectCommitment, cpiCommitment, expiresAt,
      transactionCommitment: canonicalDigest(review.payload.transaction), bounds, simulation,
      reviewedManaged: review.payload.execution?.verified.settlement.managed,
    };
  }
  /** The durable consent fields a signing or dispatch boundary must match. */
  function inspectionEffectCommitment(inspection: OrderEvidence["inspection"]) {
    if ("settlement" in inspection) return inspection.settlement.balanceEffectCommitment;
    if ("simulation" in inspection && inspection.simulation && "effects" in inspection.simulation) {
      return inspection.simulation.effects.balanceEffectCommitment;
    }
    return null;
  }
  function consentBoundary(review: StoredReview) {
    const { order, execution } = review.payload;
    const inspection = order.inspection;
    return {
      authorization: review.payload.authorization ?? null,
      managedSale: review.payload.managedSaleAuthorization ?? null,
      messageCommitment: "messageCommitment" in inspection ? inspection.messageCommitment : null,
      effectCommitment: inspectionEffectCommitment(inspection),
      policyCommitment: execution?.policyCommitment ?? null,
      direction: order.terms.direction, inputAtoms: order.terms.inputAtoms,
      expectedOutputAtoms: order.terms.expectedOutputAtoms, minimumOutputAtoms: order.terms.minimumOutputAtoms,
    };
  }
  type LockedIntent = { approval: { terms?: Record<string, unknown>; origin?: unknown } | null;
    effect_commitment: string; account_commitment: string; expires_at_ms: string; bounds: unknown };
  /**
   * One verifier for every durable financial boundary. It locks the intent and
   * recomputes the canonical projection from the frozen review plus the
   * persisted row, then compares it with the append-only seal. A partial SQL
   * predicate list is never the sole consent check.
   */
  async function verifyLockedConsent(tx: TransactionSql, review: StoredReview, operationId: string, missing: string,
    simulation?: RefreshedSimulation | null) {
    const [intent] = await tx<LockedIntent[]>`
      SELECT approval, effect_commitment, account_commitment, expires_at_ms, bounds
      FROM debro_transactions.intents
      WHERE id = ${operationId} AND canary_policy IS NOT NULL
      FOR UPDATE
    `;
    if (!intent) throw new Error(missing);
    const terms = intent.approval && typeof intent.approval.terms === "object" ? intent.approval.terms : null;
    if (!terms) throw new Error("changed-canary-approval");
    verifyApprovalSeal(projectionInput(review, operationId, terms, intent.approval?.origin, intent.effect_commitment,
      intent.account_commitment, Number(intent.expires_at_ms), intent.bounds, simulation), await approvalSeal(tx, operationId));
    return intent;
  }
  /**
   * The refreshed simulation is an observation, so its costs are checked
   * against the approved policy here instead of being trusted because the
   * approval terms were derived from the same candidate.
   */
  function checkRefreshedPolicy(simulation: RefreshedSimulation | null | undefined,
    policy: InvestmentExecutionPolicy | null | undefined, execution: StoredReview["payload"]["execution"],
    direction: "buy" | "sell") {
    if (!simulation || !policy) return;
    const fail = (code: CanaryReviewDiagnostic["code"], actual: string, limit: string | number) => {
      throw new CanaryReviewFailure(code, { metadata: {
        actual: exactDiagnosticAmount(actual), limit: exactDiagnosticAmount(limit) } });
    };
    if (u64(simulation.costs.feeLamports) > BigInt(policy.maximumNetworkLamports)) {
      fail("policy_network_fee", simulation.costs.feeLamports, policy.maximumNetworkLamports);
    }
    if (u64(simulation.costs.rentLamports) > BigInt(policy.maximumRentLamports)) {
      fail("policy_rent", simulation.costs.rentLamports, policy.maximumRentLamports);
    }
    if (u64(simulation.costs.userPayableAdditionalLamports) > u64(policy.maximumUserNativeLamports)) {
      fail("policy_campaign_native_cost", simulation.costs.userPayableAdditionalLamports, policy.maximumUserNativeLamports);
    }
    if (policy.version === d4aInvestmentPolicy.version && direction === "sell" &&
        execution?.verified.settlement.managed !== undefined) {
      const cap = u64(d4aManagedSaleAuthorization.maximumQuotedOutputAtoms);
      if (u64(simulation.outputCreditAtoms) > cap) fail("policy_sale_output_quoted", simulation.outputCreditAtoms, String(cap));
    }
  }
  type ConsentRow = { id: string; canary_review_id: string; payload_hash: string; approval: Record<string, unknown> | null;
    effect_commitment: string; account_commitment: string; expires_at_ms: string; bounds: unknown;
    format: "current-v2" | "legacy"; payload: StoredReview["payload"]; commitment: string };
  /**
   * Read-only consent check used before any expiry or release mutation. It
   * authenticates the frozen review and the append-only seal for the row, and
   * returns false instead of trusting a mutable approval field.
   */
  async function verifyStoredConsent(query: Sql | TransactionSql, row: ConsentRow) {
    const approval = row.approval;
    if (row.format === "legacy") {
      try {
        verifyLegacyProvenance({ operationId: row.id, reviewCommitment: row.commitment,
          payloadHash: row.payload_hash, approvalCommitment: approval?.commitment as string | undefined },
          await legacyProvenance(row.id, query));
        return true;
      } catch {
        return false;
      }
    }
    const terms = approval && typeof approval.terms === "object" ? approval.terms as Record<string, unknown> : null;
    if (!approval || !terms) return false;
    try {
      if (row.commitment !== canonicalDigest({ reviewId: row.canary_review_id, payload: row.payload })) return false;
      verifyApprovalSeal(projectionInput({ id: row.canary_review_id, commitment: row.commitment,
        payload: row.payload } as StoredReview, row.id, terms, approval.origin, row.effect_commitment,
        row.account_commitment, Number(row.expires_at_ms), row.bounds), await approvalSeal(query, row.canary_review_id));
      return true;
    } catch {
      return false;
    }
  }
  /**
   * Release only expired, unclaimed obligations whose consent still verifies.
   * Rows that fail verification keep their reservation and block admission.
   */
  async function releaseUnclaimed(query: Sql | TransactionSql, ids: readonly string[], at: number) {
    const released = new Set<string>();
    for (const id of ids) {
      const [row] = await query<ConsentRow[]>`
        SELECT i.id, i.canary_review_id, i.payload_hash, i.approval, i.effect_commitment, i.account_commitment,
          i.expires_at_ms, i.bounds, r.format, r.payload, r.commitment
        FROM debro_transactions.intents i JOIN debro_transactions.canary_reviews r ON i.canary_review_id = r.id
        WHERE i.id = ${id}
        FOR UPDATE OF i
      `;
      if (!row || !(await verifyStoredConsent(query, row))) continue;
      await query`
        UPDATE debro_transactions.intents SET status = 'expired', reservation = 'released', updated_at_ms = ${at},
          reconciliation = ${query.json({ kind: "unclaimed-expiry", observedAt: at })}
        WHERE id = ${id} AND status IN ('prepared', 'signing') AND reservation = 'held'
          AND expires_at_ms <= ${at} AND attempt_id IS NULL AND signature IS NULL AND submission_at_ms IS NULL
      `;
      released.add(id);
    }
    return released;
  }
  function evidence(review: StoredReview, policy?: InvestmentExecutionPolicy | null) {
    const { order } = review.payload;
    if (review.payload.execution) {
      const { execution, providerRequestId, transaction } = review.payload;
      if (!policy || policy.version !== order.policy || digest(policy) !== execution.policyCommitment ||
          !("settlement" in order.inspection) || execution.verified.raw.requestId !== providerRequestId ||
          execution.verified.raw.transaction !== transaction) throw new Error("changed-investment-policy");
      const authorization: ExecutionAuthorization = { slippage: review.payload.authorization,
        managedSale: review.payload.managedSaleAuthorization };
      try {
        authorizeSlippage(policy, review.payload.slippage, authorization.slippage);
      } catch (error) {
        if (error instanceof Error && error.message === "invalid-slippage-setting") throw error;
        if (error instanceof Error && error.message === "slippage-outside-authorization") {
          throw new CanaryReviewFailure("policy_slippage", { metadata: {
            actual: review.payload.slippage?.mode === "custom" ? review.payload.slippage.bps : undefined,
            limit: d4aAuthorization.customSlippage.maximumBps } });
        }
        throw new CanaryReviewFailure("policy_authorization");
      }
      const managedSale = order.terms.direction === "sell" && execution.verified.settlement.managed !== undefined;
      if (policy.version === d4aInvestmentPolicy.version && managedSale &&
          !isD4aAuthorization(authorization.slippage)) {
        throw new CanaryReviewFailure("policy_authorization");
      }
      if (policy.version === d4aInvestmentPolicy.version && managedSale &&
          !isD4aManagedSaleAuthorization(authorization.managedSale)) {
        throw new CanaryReviewFailure("policy_managed_sale_authorization", { metadata: {
          actual: Number(execution.verified.candidate.expectedOutputAtoms),
          limit: Number(d4aManagedSaleAuthorization.maximumQuotedOutputAtoms) } });
      }
      try {
        checkExecutionOrder(policy, execution.verified, execution.leg,
          slippageCeilingBps(review.payload.slippage, policy.maximumSlippageBps), authorization);
      } catch (error) {
        const cap = u64(d4aManagedSaleAuthorization.maximumQuotedOutputAtoms);
        const simulated = execution.verified.candidate.simulatedOutputAtoms;
        if (managedSale && (u64(execution.verified.candidate.expectedOutputAtoms) > cap ||
            simulated !== null && u64(simulated) > cap)) {
          throw new CanaryReviewFailure("policy_sale_output_quoted", { metadata: {
            actual: Number(u64(execution.verified.candidate.expectedOutputAtoms) > cap ? execution.verified.candidate.expectedOutputAtoms : simulated),
            limit: Number(cap) } });
        }
        throw error;
      }
      return { ...order, inspection: order.inspection, effects: order.inspection.settlement };
    }
    if (policy) throw new Error("changed-investment-policy");
    if (order?.profile !== liveCanaryProfile || order.policy !== canaryPolicy.version ||
        !("messageCommitment" in order.inspection) || !("blockhashSlot" in order.inspection) ||
        !("simulation" in order.inspection) || !order.inspection.simulation ||
        order.inspection.simulation.status !== "verified" || !("effects" in order.inspection.simulation)) {
      throw new Error("unverified-live-review");
    }
    const { effects } = order.inspection.simulation;
    if (!effects.balanceEffectCommitment || !effects.cpiCommitment) throw new Error("incomplete-live-effects");
    return { ...order, inspection: order.inspection,
      effects: { ...effects, balanceEffectCommitment: effects.balanceEffectCommitment } };
  }
  function authorizeFresh(owner: Owner, review: StoredReview, balance: CanaryBalance, authorizationUntil: number, policy?: InvestmentExecutionPolicy | null) {
    const order = evidence(review, policy);
    const at = now();
    const deadline = Math.min(Number(review.expires_at_ms), balance.expiresAt, authorizationUntil);
    const spend = order.terms.direction === "buy" ? balance.usdc : balance.xstock;
    if (balance.userId !== owner.userId || balance.sessionId !== owner.sessionId || balance.wallet !== owner.wallet ||
        balance.network !== "mainnet" || balance.environment !== environment || at < balance.observedAt || at >= deadline ||
        order.spendAccount !== spend.account || u64(order.terms.inputAtoms) > u64(spend.atoms)) {
      throw new Error("canary-review-or-funds-expired");
    }
    return { order, at, spend, deadline };
  }
  const present = (row: StoredReview | undefined) => {
    if (!row || now() >= Number(row.expires_at_ms)) throw new CanaryReviewFailure("review_expired");
    const execution = row.payload.execution;
    // Reviews persisted before the favorable flag existed still carry the
    // signed Jupiter impact, so recover the historical sign from it.
    const presentation = execution ? {
      ...execution.presentation,
      ...(execution.presentation.priceImpactFavorable === undefined && row.payload.priceImpactPercent !== undefined
        ? { priceImpactFavorable: row.payload.priceImpactPercent > 0 } : {}),
    } : undefined;
    return { operationId: row.id, commitment: row.commitment, terms: row.payload.terms,
      slippage: normalizeSlippageSetting(row.payload.slippage),
      authorizationRevision: row.payload.authorization,
      ...(execution ? { execution: execution.display, presentation,
        authorization: execution.parent ? { deadline: execution.parent.deadline } : undefined, messageCommitment: execution.verified.candidate.messageCommitment,
        requestInputAtoms: execution.requestInputAtoms } : {}),
      // Presentation-only routing history stored beside the committed payload.
      ...(row.attempts?.length ? { attempts: row.attempts } : {}) };
  };
  async function heldForAccount(query: Sql | TransactionSql, account: string, observedAt: number, parentId: string | null = null) {
    const [{ held }] = await query<{ held: string }[]>`
      -- Reservation amounts come from the append-only sealed projection, never
      -- from the runtime-writable approval JSON on the intent row.
      SELECT coalesce(sum(
        CASE WHEN i.reservation = 'held' AND jsonb_typeof(s.projection -> 'parent') = 'object'
          THEN (s.projection #>> '{parent,budgetAtoms}')::numeric
        ELSE CASE WHEN i.reservation = 'held' OR (i.status = 'finalized' AND i.updated_at_ms >= ${observedAt})
          THEN i.spend_atoms ELSE 0 END END
        + CASE WHEN i.status = 'finalized' AND i.id IS DISTINCT FROM ${parentId}::uuid
          AND jsonb_typeof(s.projection -> 'parent') = 'object'
          AND i.reconciliation ->> 'partial' IS NULL AND NOT EXISTS (
            SELECT 1 FROM debro_transactions.intents child
            WHERE child.approval #>> '{terms,leg,fundingId}' = i.id::text
              AND (child.attempt_id IS NOT NULL OR child.status <> 'expired')
          )
          THEN (s.projection #>> '{parent,remainingAtoms}')::numeric ELSE 0 END
      ), 0)::text AS held FROM debro_transactions.intents i
      LEFT JOIN debro_transactions.canary_approval_seals s
        ON s.review_id = i.canary_review_id AND s.intent_id = i.id
      WHERE i.network = 'mainnet' AND i.spend_account = ${account} AND i.canary_policy IS NOT NULL
    `;
    return held;
  }
  return {
    async latestFinalizedSlot(wallet: string) {
      const [{ slot }] = await sql<{ slot: string | null }[]>`
        SELECT max((reconciliation->>'slot')::numeric)::text AS slot
        FROM debro_transactions.intents WHERE wallet = ${wallet} AND canary_policy IS NOT NULL
          AND status IN ('finalized', 'failed')
      `;
      return slot === null ? null : u64(slot) as Slot;
    },
    async heldAtoms(scope: { environment: "gecko-mainnet"; network: "mainnet"; account: string; observedAt: number }) {
      if (scope.environment !== environment || scope.network !== "mainnet") throw new Error("wrong-reservation-environment");
      const at = now();
      return sql.begin(async tx => {
        const candidates = await tx<{ id: string }[]>`
          SELECT id FROM debro_transactions.intents
          WHERE network = 'mainnet' AND spend_account = ${scope.account} AND canary_policy IS NOT NULL
            AND status IN ('prepared', 'signing') AND reservation = 'held' AND expires_at_ms <= ${at}
            AND attempt_id IS NULL AND signature IS NULL AND submission_at_ms IS NULL
          FOR UPDATE
        `;
        await releaseUnclaimed(tx, candidates.map(row => row.id), at);
        return heldForAccount(tx, scope.account, scope.observedAt);
      });
    },
    async saveReview(order: CanaryOrder | GeneralCanaryOrder, idempotencyKey: string, slippage: SlippageSetting = automaticSlippage) {
      const { evidence, expiresAt, policy, inspection } = order;
      if (evidence.environment !== environment || evidence.network !== "mainnet" ||
          now() >= expiresAt || expiresAt > evidence.expiresAt || !/^[A-Za-z0-9_-]{1,128}$/u.test(idempotencyKey)) {
        throw new CanaryReviewFailure(now() >= expiresAt ? "review_expired" : "db_review_save");
      }
      const terms = { direction: order.direction, assetId: order.assetId, inputAtoms: order.inputAtoms,
        outputAtoms: order.outputAtoms, minimumOutputAtoms: order.minimumOutputAtoms, expiresAt, display: order.display, eligibleForExecution: false };
      const payload = { terms, environment, network: evidence.network, userId: evidence.userId, sessionId: evidence.sessionId,
        wallet: evidence.wallet, policy, balanceSlot: evidence.slot, balanceObservedAt: evidence.observedAt,
        orderCosts: order.orderCosts, slippageBps: order.slippageBps, priceImpactPercent: order.priceImpactPercent,
        slippage: normalizeSlippageSetting(slippage),
        authorization: "execution" in order ? order.execution.authorization :
          policy === d4aInvestmentPolicy.version ? d4aAuthorization.version : undefined,
        managedSaleAuthorization: "execution" in order ? order.execution.managedSaleAuthorization : undefined,
        providerRequestId: order.providerRequestId, transaction: order.transaction,
        order: { terms: order.terms, spendAccount: order.spendAccount, profile: order.profile, policy, inspection },
        ...("execution" in order ? { commitmentVersion: 2, execution: order.execution } : {}) };
      const id = randomUUID();
      // Financial consent always binds the review ID through the canonical
      // jsonb-safe representation. The original insertion-order digest is only
      // accepted through explicit Owner-authenticated legacy provenance.
      const commitmentFor = (reviewId: string) => canonicalDigest({ reviewId, payload });
      const row = await sql.begin(async tx => {
        await tx`
          INSERT INTO debro_transactions.canary_reviews (id, environment, user_id, session_id, wallet, idempotency_key, expires_at_ms, commitment, payload, format, attempts)
          VALUES (${id}, ${environment}, ${evidence.userId}, ${evidence.sessionId}, ${evidence.wallet}, ${idempotencyKey},
            ${expiresAt}, ${commitmentFor(id)}, ${tx.json(payload as JSONValue)}, 'current-v2',
            ${"attempts" in order && order.attempts?.length ? tx.json(order.attempts as JSONValue) : null})
          ON CONFLICT (environment, user_id, session_id, wallet, idempotency_key) DO NOTHING
        `;
        const [stored] = await tx<StoredReview[]>`
          SELECT id, wallet, expires_at_ms, commitment, payload, format, attempts FROM debro_transactions.canary_reviews
          WHERE environment = ${environment} AND user_id = ${evidence.userId} AND session_id = ${evidence.sessionId}
            AND wallet = ${evidence.wallet} AND idempotency_key = ${idempotencyKey}
        `;
        if (!stored || stored.format !== "current-v2" || stored.commitment !== commitmentFor(stored.id)) throw new CanaryReviewFailure("review_idempotency_conflict");
        return stored;
      });
      return present(row);
    },
    async getReviewByRequest(owner: Owner, idempotencyKey: string) {
      const [row] = await sql<StoredReview[]>`
        SELECT id, wallet, expires_at_ms, commitment, payload, format, attempts FROM debro_transactions.canary_reviews
        WHERE environment = ${environment} AND user_id = ${owner.userId} AND session_id = ${owner.sessionId}
          AND wallet = ${owner.wallet} AND idempotency_key = ${idempotencyKey}
      `;
      return row ? present(row) : null;
    },
    async getReview(owner: Owner, operationId: string) {
      return present(await loadReview(owner, operationId));
    },
    async reserveApproved(owner: Owner, operationId: string, commitment: string, balance: CanaryBalance, authorizationUntil: number, policy?: InvestmentExecutionPolicy | null, derived = false, simulation?: RefreshedSimulation | null) {
      const review = currentReview(await loadReview(owner, operationId));
      if (review.commitment !== commitment) throw new Error("changed-canary-review");
      return sql.begin(async tx => {
        await tx`SELECT pg_advisory_xact_lock(38142097, hashtext(${owner.userId}))`;
        const current = now();
        const expired = await tx<{ id: string }[]>`
          SELECT id FROM debro_transactions.intents
          WHERE wallet = ${owner.wallet} AND canary_policy IS NOT NULL AND status IN ('prepared', 'signing')
            AND reservation = 'held' AND attempt_id IS NULL AND signature IS NULL AND submission_at_ms IS NULL
            AND expires_at_ms <= ${current}
          FOR UPDATE
        `;
        const released = await releaseUnclaimed(tx, expired.map(row => row.id), current);
        // An expired obligation whose consent no longer verifies keeps its
        // reservation and blocks admission until the Owner resolves it.
        if (expired.some(row => !released.has(row.id))) throw new Error("unresolved-canary-campaign");
        const prior = await tx<Journal[]>`
          SELECT id, status, reservation, approval->>'commitment' AS commitment, attempt_id, approval #> '{terms,parent}' AS parent,
            approval #>> '{terms,sessionId}' AS session_id, approval #>> '{terms,direction}' AS direction, spend_atoms::text AS input_atoms,
            bounds->>'quotedOutputAtoms' AS output_atoms, reconciliation, approval #> '{terms,leg}' AS leg,
            approval #>> '{terms,costs,userPayableAdditionalLamports}' AS user_native_atoms
          FROM debro_transactions.intents i WHERE wallet = ${owner.wallet} AND canary_policy = ${policy?.version ?? canaryPolicy.version}
            AND (EXISTS (SELECT 1 FROM debro_transactions.canary_approval_seals s
                WHERE s.review_id = i.canary_review_id AND s.intent_id = i.id)
              OR EXISTS (SELECT 1 FROM debro_transactions.canary_legacy_provenance p WHERE p.operation_id = i.id))
          ORDER BY created_at_ms, id
        `;
        const existing = prior.find(row => row.id === operationId);
        if (existing) {
          if (existing.commitment !== commitment) throw new Error("changed-canary-approval");
          const seal = await approvalSeal(tx, operationId);
          if (!seal || seal.intent_id !== operationId || seal.commitment !== commitment) throw new Error("changed-canary-approval");
          await verifyLockedConsent(tx, review, operationId, "changed-canary-approval");
          // A retry re-derives a fresh observation, so replay authenticates and
          // bounds the sealed evidence, never the newly observed one.
          const sealedSimulation = seal.projection && typeof seal.projection === "object"
            ? (seal.projection as { simulation?: RefreshedSimulation | null }).simulation ?? null : null;
          checkRefreshedPolicy(sealedSimulation, policy, review.payload.execution, review.payload.order.terms.direction);
          return { operationId, status: existing.status };
        }
        const [unproven] = await tx`
          SELECT 1 FROM debro_transactions.intents i
          WHERE i.wallet = ${owner.wallet} AND i.canary_policy IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM debro_transactions.canary_approval_seals s
              WHERE s.review_id = i.canary_review_id AND s.intent_id = i.id)
            AND NOT EXISTS (SELECT 1 FROM debro_transactions.canary_legacy_provenance p WHERE p.operation_id = i.id)
            AND (i.reservation = 'held' OR i.status <> 'expired' OR i.attempt_id IS NOT NULL)
          LIMIT 1
        `;
        // An unknown or unauthenticated obligation retains exposure and blocks
        // admission until the Owner resolves or imports it. It must never be
        // silently excluded from the campaign limits.
        if (unproven) throw new Error("unresolved-canary-campaign");
        // The wallet-wide unique index also protects simultaneous reservations.
        // A finalized funding leg can still hold a continuation budget without a held intent.
        const [otherCampaignHold] = await tx`
          SELECT 1 FROM debro_transactions.intents i
          WHERE i.wallet = ${owner.wallet} AND i.canary_policy <> ${policy?.version ?? canaryPolicy.version}
            AND (EXISTS (SELECT 1 FROM debro_transactions.canary_approval_seals s
                WHERE s.review_id = i.canary_review_id AND s.intent_id = i.id)
              OR EXISTS (SELECT 1 FROM debro_transactions.canary_legacy_provenance p WHERE p.operation_id = i.id))
            AND (i.reservation = 'held' OR (
              i.status = 'finalized' AND i.approval #> '{terms,parent}' IS NOT NULL
              AND i.reconciliation->>'partial' IS NULL AND NOT EXISTS (
                SELECT 1 FROM debro_transactions.intents child
                WHERE child.approval #>> '{terms,leg,fundingId}' = i.id::text
                  AND (child.attempt_id IS NOT NULL OR child.status <> 'expired')
              )
            ))
          LIMIT 1
        `;
        if (otherCampaignHold) throw new Error("unresolved-canary-campaign");
        const { order, at, spend, deadline: reviewDeadline } = authorizeFresh(owner, review, balance, authorizationUntil, policy);
        const { direction, inputAtoms, expectedOutputAtoms, minimumOutputAtoms } = order.terms;
        const counted = prior.filter(row => row.reservation !== "released" || row.attempt_id !== null);
        const buy = counted.find(row => row.direction === "buy" && row.status === "finalized");
        const execution = review.payload.execution;
        let deadline = reviewDeadline;
        let origin: { kind: "parent-investment"; id: string; commitment: string; finalizedFunding: Journal["reconciliation"] } |
          { kind: "user-confirmation" } = { kind: "user-confirmation" };
        if (derived && (!policy?.allowBoundedContinuation || execution?.leg.kind !== "investment")) {
          throw new Error("investment-continuation-unauthorized");
        }
        if (policy && execution) {
          const { leg } = execution;
          const funding = counted.find(row => row.leg?.kind === "funding" && row.status === "finalized");
          const filledBuy = counted.find(row => row.direction === "buy" && row.leg?.kind !== "funding" && row.status === "finalized");
          const fundingDebit = u64(funding?.reconciliation?.inputDebitAtoms ?? "0");
          const buyDebit = u64(filledBuy?.reconciliation?.inputDebitAtoms ?? "0");
          const buyVolume = policy.exactBuyAtoms === undefined ? buyDebit : u64(filledBuy?.input_atoms ?? "0");
          const eligiblePurchase = filledBuy && (policy.exactBuyAtoms === undefined ||
            (filledBuy.leg?.kind === "direct" && filledBuy.attempt_id !== null &&
              filledBuy.input_atoms === policy.exactBuyAtoms && buyDebit === buyVolume));
          const hasContinuation = prior.some(row => row.leg?.kind === "investment" && (row.status !== "expired" || row.attempt_id !== null));
          const nativeAuthorized = counted.reduce((sum, row) => sum + u64(row.user_native_atoms ?? "0"),
            u64(order.terms.costs.userPayableAdditionalLamports));
          const fail = (code: CanaryReviewDiagnostic["code"],
            actual: number | bigint | string, limit: number | bigint | string) => {
            throw new CanaryReviewFailure(code, { metadata: {
              actual: exactDiagnosticAmount(actual), limit: exactDiagnosticAmount(limit) } });
          };
          const unresolved = counted.filter(row => row.reservation === "held" || row.status === "failed").length;
          if (unresolved > 0) {
            fail("policy_campaign_unresolved", unresolved, 0);
          }
          if (counted.length >= policy.maximumOrders) {
            fail("policy_campaign_operations", counted.length, policy.maximumOrders);
          }
          if (nativeAuthorized > u64(policy.maximumCampaignUserNativeLamports)) {
            fail("policy_campaign_native_cost", nativeAuthorized, u64(policy.maximumCampaignUserNativeLamports));
          }
          if (direction === "buy") {
            if (leg.kind === "investment") {
              if (!funding || funding.id !== leg.fundingId || funding.reconciliation?.partial || hasContinuation ||
                  !fundingDebit || funding.leg?.totalBudgetAtoms !== leg.totalBudgetAtoms ||
                  leg.fundingEvidence.debitAtoms !== funding.reconciliation?.inputDebitAtoms ||
                  leg.fundingEvidence.creditLamports !== funding.reconciliation?.outputCreditAtoms ||
                  leg.fundingEvidence.slot !== funding.reconciliation?.slot || fundingDebit + u64(inputAtoms) !== u64(leg.totalBudgetAtoms)) {
                throw new Error("investment-continuation-unauthorized");
              }
            } else {
              if (counted.length !== 0) fail("policy_campaign_operations", counted.length, 1);
              if (leg.kind === "funding" ? u64(inputAtoms) >= u64(leg.totalBudgetAtoms) : inputAtoms !== leg.totalBudgetAtoms) {
                fail("policy_buy_amount", inputAtoms, leg.totalBudgetAtoms);
              }
            }
          } else {
            if (leg.kind !== "direct") throw new Error("investment-campaign-limit");
            if (counted.some(row => row.direction === "sell")) fail("policy_campaign_operations", 1, 1);
            if (policy.saleRequiresCampaignPurchase && !eligiblePurchase) fail("policy_campaign_unresolved", 0, 1);
            if (policy.saleRequiresCampaignPurchase &&
                u64(inputAtoms) > u64(filledBuy?.reconciliation?.outputCreditAtoms ?? "0")) {
              fail("policy_sell_volume", inputAtoms, filledBuy?.reconciliation?.outputCreditAtoms ?? "0");
            }
            if (u64(expectedOutputAtoms) > u64(policy.maximumSellOutputAtoms)) {
              fail("policy_sell_volume", expectedOutputAtoms, policy.maximumSellOutputAtoms);
            }
            if (fundingDebit + buyVolume + u64(expectedOutputAtoms) > u64(policy.maximumQuotedVolumeUsdcAtoms)) {
              fail("policy_quoted_volume", fundingDebit + buyVolume + u64(expectedOutputAtoms), policy.maximumQuotedVolumeUsdcAtoms);
            }
          }
          if (derived) {
            const parent = funding?.parent;
            const candidate = execution.verified.candidate;
            if (!funding || !parent || funding.session_id !== owner.sessionId || parent.budgetAtoms !== leg.totalBudgetAtoms ||
                fundingDebit !== u64(parent.fundingDebitAtoms) || fundingDebit > u64(parent.maximumFundingAtoms) ||
                u64(funding.reconciliation?.outputCreditAtoms ?? "0") < u64(parent.fundingMinimumCreditAtoms) ||
                !(Math.abs(Number(execution.verified.raw.priceImpact)) * 100 <= parent.maximumPriceImpactBps) ||
                !withinInvestmentAuthorization(parent, { ...candidate, assetMint: order.terms.assetMint,
                  quantityScale: order.terms.quantityScale }, now())) {
              throw new Error("investment-continuation-unauthorized");
            }
            deadline = Math.min(deadline, parent.deadline);
            origin = { kind: "parent-investment", id: funding.id, commitment: funding.commitment, finalizedFunding: funding.reconciliation };
          }
        } else if (counted.some(row => row.reservation === "held" || row.status === "failed") ||
            counted.length >= canaryPolicy.maximumOrders ||
            (direction === "buy" ? counted.length !== 0 || u64(inputAtoms) > u64(canaryPolicy.campaignCapitalAtoms) :
              !buy || counted.length !== 1 || u64(inputAtoms) > u64(buy.output_atoms) ||
              u64(buy.input_atoms) + u64(expectedOutputAtoms) > u64(canaryPolicy.maximumSettledVolumeUsdcAtoms))) {
          throw new Error("canary-campaign-limit");
        }
        await tx`SELECT pg_advisory_xact_lock(38142098, hashtext(${spend.account}))`;
        const held = await heldForAccount(tx, spend.account, balance.observedAt,
          execution?.leg.kind === "investment" ? execution.leg.fundingId : null);
        const created = now();
        if (created < at || created >= deadline) throw new Error("canary-reservation-unavailable");
        // The existing freshness window also applies to the refreshed
        // observation at first approval. Replay and recovery authenticate the
        // sealed evidence instead and are not re-aged here.
        if (simulation && (simulation.observedAt > created ||
            created - simulation.observedAt > Number(policy?.freshnessMs ?? canaryPolicy.freshnessMs) ||
            simulation.observedAt < Number(balance.observedAt))) {
          throw new Error("stale-canary-simulation");
        }
        const requested = BigInt(held) + u64(execution?.parent?.budgetAtoms ?? inputAtoms);
        if (requested > u64(spend.atoms)) {
          throw new CanaryReviewFailure("policy_reservation", { metadata: {
            actual: exactDiagnosticAmount(requested), limit: exactDiagnosticAmount(u64(spend.atoms)) } });
        }
        const decoded = decodeV0Transaction(review.payload.transaction);
        const [inputMint, outputMint] = execution ? [execution.verified.candidate.inputMint, execution.verified.candidate.outputMint] : direction === "buy" ? [walletNetworks.mainnet.usdcMint, order.terms.assetMint] :
          [order.terms.assetMint, walletNetworks.mainnet.usdcMint];
        const bounds = { inputMint, outputMint, inputAtoms, quotedOutputAtoms: expectedOutputAtoms, minimumOutputAtoms,
          blockhash: decoded.message.lifetimeToken, lastValidBlockHeight: order.inspection.providerLastValidBlockHeight };
        const messageCommitment = order.inspection.messageCommitment;
        const providerRequestId = review.payload.providerRequestId;
        const approval = { approvedAt: created, origin, commitment, expiresAt: deadline, terms: { ...order.terms, operationId,
          userId: owner.userId, sessionId: owner.sessionId, wallet: owner.wallet, messageCommitment, providerRequestId,
          policy: order.policy, profile: order.profile, signers: decoded.signers, inputMint, outputMint,
          slippage: normalizeSlippageSetting(review.payload.slippage),
          authorization: review.payload.authorization,
          managedSaleAuthorization: review.payload.managedSaleAuthorization,
          ...(execution?.verified.settlement.managed?.terms.fee ? {
            fee: execution.verified.settlement.managed.terms.fee,
            ...(execution.verified.settlement.managed.terms.effectiveMinimumOutputAtoms === undefined ? {} :
              { managedMinimumOutputAtoms: execution.verified.settlement.managed.terms.effectiveMinimumOutputAtoms }),
          } : {}),
          ...(execution ? { leg: execution.leg, ...(execution.parent ? { parent: execution.parent } : {}), policyCommitment: execution.policyCommitment } : {}) } };
        // The seal is written once, atomically with the reservation, and is
        // never derived from caller-supplied state alone. Executable approvals
        // must carry the independently refreshed simulation they were reviewed
        // against so the seal binds its identity, debit, floor and costs.
        if (execution && simulation == null) throw new Error("canary-refreshed-simulation-required");
        const projectionCommitment = approvalProjectionCommitment(projectionInput(review, operationId, approval.terms,
          origin, order.effects.balanceEffectCommitment, order.effects.cpiCommitment, deadline, bounds, simulation));
        await tx`
          INSERT INTO debro_transactions.canary_approval_seals (environment, review_id, intent_id, commitment,
            projection, projection_commitment, authorization_revision, managed_sale_authorization, policy_commitment,
            message_commitment, effect_commitment, sealed_at_ms)
          VALUES (${environment}, ${operationId}, ${operationId}, ${commitment}, ${tx.json(approvalProjection(projectionInput(review, operationId, approval.terms,
            origin, order.effects.balanceEffectCommitment, order.effects.cpiCommitment, deadline, bounds, simulation)) as JSONValue)}, ${projectionCommitment},
            ${review.payload.authorization ?? null}, ${review.payload.managedSaleAuthorization ?? null},
            ${execution?.policyCommitment ?? null}, ${messageCommitment}, ${order.effects.balanceEffectCommitment}, ${created})
          ON CONFLICT (environment, review_id) DO NOTHING
        `;
        const seal = await approvalSeal(tx, operationId);
        verifyApprovalSeal(projectionInput(review, operationId, approval.terms, origin, order.effects.balanceEffectCommitment,
          order.effects.cpiCommitment, deadline, bounds, simulation), seal);
        // The 2 USDC cap applies to the managed sale quote and every
        // pre-approval simulation, so the refreshed credit is capped too.
        checkRefreshedPolicy(simulation, policy, execution, direction);
        await tx`
          INSERT INTO debro_transactions.intents (id, user_id, wallet, network, idempotency_key, provider_request_id,
            payload_hash, message_commitment, account_commitment, effect_commitment, bounds, status, created_at_ms,
            updated_at_ms, expires_at_ms, reserved_day, reservation, approval, spend_atoms, spend_account, canary_policy, canary_review_id)
          VALUES (${operationId}, ${owner.userId}, ${owner.wallet}, 'mainnet', ${operationId}, ${providerRequestId},
            ${commitment}, ${messageCommitment}, ${order.effects.cpiCommitment}, ${order.effects.balanceEffectCommitment},
            ${tx.json(bounds)}, 'prepared', ${created}, ${created}, ${deadline}, ${isoDay(created)}, 'held',
            ${tx.json(approval)}, ${inputAtoms}, ${spend.account}, ${order.policy}, ${operationId})
        `;
        return { operationId, status: "prepared" as const };
      });
    },
    async getExecutionEvidence(owner: Owner, operationId: string, balance: CanaryBalance, authorizationUntil: number, policy?: InvestmentExecutionPolicy | null) {
      const review = currentReview(await loadReview(owner, operationId));
      const { order, deadline } = authorizeFresh(owner, review, balance, authorizationUntil, policy);
      const [approved] = await sql<{ deadline: string }[]>`
        SELECT expires_at_ms AS deadline FROM debro_transactions.intents WHERE id = ${operationId}
      `;
      return { order, deadline: Math.min(deadline, approved ? Number(approved.deadline) : Infinity), transaction: review.payload.transaction, providerRequestId: review.payload.providerRequestId,
        commitment: review.commitment, execution: review.payload.execution,
        authorization: review.payload.authorization, managedSaleAuthorization: review.payload.managedSaleAuthorization };
    },
    async startSigning(owner: Owner, operationId: string, commitment: string) {
      const at = now();
      return sql.begin(async tx => {
        const review = currentReview(await loadReview(owner, operationId, tx));
        if (review.commitment !== commitment) throw new Error("changed-canary-review");
        const consent = consentBoundary(review);
        await verifyLockedConsent(tx, review, operationId, "canary-signing-unavailable");
        const [row] = await tx`
          UPDATE debro_transactions.intents SET status = 'signing', updated_at_ms = ${at}
          WHERE id = ${operationId} AND user_id = ${owner.userId} AND wallet = ${owner.wallet} AND canary_policy IS NOT NULL
            AND approval->>'commitment' = ${commitment} AND approval #>> '{terms,sessionId}' = ${owner.sessionId}
            AND payload_hash = ${commitment}
            AND EXISTS (SELECT 1 FROM debro_transactions.canary_approval_seals s
              WHERE s.review_id = debro_transactions.intents.canary_review_id AND s.intent_id = debro_transactions.intents.id
                AND s.commitment = debro_transactions.intents.payload_hash
                AND s.message_commitment = debro_transactions.intents.message_commitment
                AND s.effect_commitment = debro_transactions.intents.effect_commitment)
            AND approval #>> '{terms,authorization}' IS NOT DISTINCT FROM ${consent.authorization}::text
            AND approval #>> '{terms,managedSaleAuthorization}' IS NOT DISTINCT FROM ${consent.managedSale}::text
            AND approval #>> '{terms,messageCommitment}' = ${consent.messageCommitment}
            AND approval #>> '{terms,policyCommitment}' IS NOT DISTINCT FROM ${consent.policyCommitment}::text
            AND effect_commitment = ${consent.effectCommitment}
            AND approval #>> '{terms,direction}' = ${consent.direction}
            AND approval #>> '{terms,inputAtoms}' = ${consent.inputAtoms}
            AND approval #>> '{terms,expectedOutputAtoms}' = ${consent.expectedOutputAtoms}
            AND approval #>> '{terms,minimumOutputAtoms}' = ${consent.minimumOutputAtoms}
            AND status = 'prepared' AND attempt_id IS NULL AND expires_at_ms > ${at} AND updated_at_ms <= ${at}
          RETURNING id
        `;
        if (!row) throw new Error("canary-signing-unavailable");
      });
    },
    async claimSubmission(owner: Owner, operationId: string, commitment: string, slots: (string | null)[]) {
      const at = now();
      const attemptId = randomUUID();
      return sql.begin(async tx => {
        const review = currentReview(await loadReview(owner, operationId, tx));
        if (review.commitment !== commitment) throw new Error("changed-canary-review");
        const consent = consentBoundary(review);
        await verifyLockedConsent(tx, review, operationId, "canary-submission-unavailable");
        // Claim only signatures that verify against the exact approved wire
        // message and its signer order; never record an unapproved signer.
        await verifyClaimedSignatures(review.payload.transaction, slots);
        const [row] = await tx<{ id: string; attempt_id: string; provider_request_id: string; signer_slots: (string | null)[];
          signature: string | null; message_commitment: string; bounds: { inputAtoms?: string; quotedOutputAtoms?: string;
            minimumOutputAtoms?: string } | null; expires_at_ms: string }[]>`
          UPDATE debro_transactions.intents SET status = 'pending', updated_at_ms = ${at}, submission_at_ms = ${at},
            attempt_id = ${attemptId}, signer_slots = ${tx.json(slots)}, signature = ${slots[0]}
          WHERE id = ${operationId} AND user_id = ${owner.userId} AND wallet = ${owner.wallet} AND canary_policy IS NOT NULL
            AND approval->>'commitment' = ${commitment} AND approval #>> '{terms,sessionId}' = ${owner.sessionId}
            AND payload_hash = ${commitment}
            AND EXISTS (SELECT 1 FROM debro_transactions.canary_approval_seals s
              WHERE s.review_id = debro_transactions.intents.canary_review_id AND s.intent_id = debro_transactions.intents.id
                AND s.commitment = debro_transactions.intents.payload_hash
                AND s.message_commitment = debro_transactions.intents.message_commitment
                AND s.effect_commitment = debro_transactions.intents.effect_commitment)
            AND approval #>> '{terms,authorization}' IS NOT DISTINCT FROM ${consent.authorization}::text
            AND approval #>> '{terms,managedSaleAuthorization}' IS NOT DISTINCT FROM ${consent.managedSale}::text
            AND approval #>> '{terms,messageCommitment}' = ${consent.messageCommitment}
            AND approval #>> '{terms,policyCommitment}' IS NOT DISTINCT FROM ${consent.policyCommitment}::text
            AND effect_commitment = ${consent.effectCommitment}
            AND approval #>> '{terms,direction}' = ${consent.direction}
            AND approval #>> '{terms,inputAtoms}' = ${consent.inputAtoms}
            AND approval #>> '{terms,expectedOutputAtoms}' = ${consent.expectedOutputAtoms}
            AND approval #>> '{terms,minimumOutputAtoms}' = ${consent.minimumOutputAtoms}
            AND status = 'signing' AND expires_at_ms > ${at} AND updated_at_ms <= ${at}
          RETURNING id, attempt_id, provider_request_id, signer_slots, signature, message_commitment, bounds, expires_at_ms
        `;
        if (!row) throw new Error("canary-submission-unavailable");
        if (row.bounds?.inputAtoms === undefined || row.bounds.quotedOutputAtoms === undefined ||
            row.bounds.minimumOutputAtoms === undefined) throw new Error("incomplete-claimed-packet");
        // Dispatch only the exact claimed snapshot, never the pre-claim review.
        return { attemptId: row.attempt_id, providerRequestId: row.provider_request_id, signerSlots: row.signer_slots,
          signature: row.signature, messageCommitment: row.message_commitment, expiresAt: Number(row.expires_at_ms),
          inputAtoms: row.bounds.inputAtoms, outputAtoms: row.bounds.quotedOutputAtoms,
          minimumOutputAtoms: row.bounds.minimumOutputAtoms };
      });
    },
    async recordOutcome(operationId: string, attemptId: string, outcome: ExecuteResult) {
      await sql`
        UPDATE debro_transactions.intents SET provider_outcome = ${sql.json(outcome)}
        WHERE id = ${operationId} AND attempt_id = ${attemptId} AND canary_policy IS NOT NULL
          AND status IN ('pending', 'finalized', 'failed') AND provider_outcome IS NULL
          AND EXISTS (SELECT 1 FROM debro_transactions.canary_approval_seals s
            WHERE s.review_id = debro_transactions.intents.canary_review_id
              AND s.intent_id = debro_transactions.intents.id AND s.commitment = debro_transactions.intents.payload_hash)
      `;
    },
    async unresolved(owner: Pick<Owner, "userId" | "wallet">) {
      const [row] = await sql<{ id: string }[]>`
        SELECT id FROM debro_transactions.intents
        WHERE user_id = ${owner.userId} AND wallet = ${owner.wallet} AND canary_policy IS NOT NULL
          AND (reservation = 'held' OR (approval #> '{terms,leg}' IS NOT NULL AND status <> 'expired')
            OR (status = 'expired' AND reconciliation->>'kind' = 'unclaimed-expiry'))
        ORDER BY (reservation = 'held') DESC, created_at_ms DESC, id DESC LIMIT 1
      `;
      return row?.id ?? null;
    },
    async operation(owner: Pick<Owner, "userId" | "wallet">, operationId: string) {
      const at = now();
      return sql.begin(async tx => {
        const [row] = await tx<(Journal & { provider_signature: string | null; provider_kind: string | null;
          payload: StoredReview["payload"]; approval: Record<string, unknown> | null; effect_commitment: string;
          account_commitment: string; payload_hash: string; message_commitment: string; bounds: Record<string, unknown> | null;
          expires_at_ms: string; format: "current-v2" | "legacy"; canary_review_id: string })[]>`
          SELECT i.id, i.status, i.attempt_id, i.signature, i.signer_slots, i.message_commitment, i.reconciliation,
            i.submission_at_ms, i.reservation, i.canary_review_id,
            i.approval #> '{terms,leg}' AS leg, i.approval #>> '{terms,sessionId}' AS session_id,
            i.approval, i.effect_commitment, i.account_commitment, i.payload_hash, i.bounds, i.expires_at_ms, r.format, r.payload,
            i.provider_outcome->>'signature' AS provider_signature, i.provider_outcome->>'kind' AS provider_kind
          FROM debro_transactions.intents i JOIN debro_transactions.canary_reviews r ON i.canary_review_id = r.id
          WHERE i.id = ${operationId} AND i.user_id = ${owner.userId} AND i.wallet = ${owner.wallet}
          FOR UPDATE OF i
        `;
        if (!row) throw new Error("canary-operation-unavailable");
        const { approval } = row;
        const terms = approval && typeof approval.terms === "object" ? approval.terms as Record<string, unknown> : null;
        const { order } = row.payload;
        const storedReview = { id: row.canary_review_id, commitment: row.payload_hash, payload: row.payload } as StoredReview;
        if (row.format === "legacy") {
          verifyLegacyProvenance({ operationId: row.id, reviewCommitment: row.payload_hash, payloadHash: row.payload_hash,
            approvalCommitment: approval?.commitment as string | undefined }, await legacyProvenance(row.id, tx));
        } else {
          if (row.payload_hash !== canonicalDigest({ reviewId: row.canary_review_id, payload: row.payload })) {
            throw new Error("changed-canary-review");
          }
          if (!approval || !terms) throw new Error("changed-canary-approval");
          verifyApprovalSeal(projectionInput(storedReview, row.id, terms, approval.origin, row.effect_commitment,
            row.account_commitment, Number(row.expires_at_ms), row.bounds), await approvalSeal(tx, row.canary_review_id));
        }
        if (!approval || !terms || approval.commitment !== row.payload_hash ||
            terms.messageCommitment !== row.message_commitment ||
            terms.policyCommitment !== row.payload.execution?.policyCommitment ||
            row.effect_commitment !== inspectionEffectCommitment(order.inspection) ||
            terms.direction !== order.terms.direction || terms.inputAtoms !== order.terms.inputAtoms ||
            terms.expectedOutputAtoms !== order.terms.expectedOutputAtoms ||
            terms.minimumOutputAtoms !== order.terms.minimumOutputAtoms) {
          throw new Error("changed-canary-approval");
        }
        if (terms.authorization !== row.payload.authorization ||
            terms.managedSaleAuthorization !== row.payload.managedSaleAuthorization) {
          throw new Error("changed-investment-authorization");
        }
        if (row.reservation === "held" && ["prepared", "signing"].includes(row.status) &&
            Number(row.expires_at_ms) <= at && row.attempt_id === null && row.signature === null && row.submission_at_ms === null) {
          await releaseUnclaimed(tx, [row.id], at);
          row.status = "expired";
          row.reservation = "released";
        }
        return row;
      });
    },
    async continuation(owner: Pick<Owner, "userId" | "wallet">, fundingId: string, policy: InvestmentExecutionPolicy) {
      const at = now();
      return sql.begin(async tx => {
        const candidates = await tx<{ id: string }[]>`
          SELECT id FROM debro_transactions.intents
          WHERE user_id = ${owner.userId} AND wallet = ${owner.wallet} AND approval #>> '{terms,leg,fundingId}' = ${fundingId}
            AND status IN ('prepared', 'signing') AND reservation = 'held' AND expires_at_ms <= ${at}
            AND attempt_id IS NULL AND signature IS NULL AND submission_at_ms IS NULL
          FOR UPDATE
        `;
        await releaseUnclaimed(tx, candidates.map(row => row.id), at);
        const [row] = await tx<{ budget: string; debit: string; credit: string; slot: string }[]>`
          SELECT i.approval #>> '{terms,leg,totalBudgetAtoms}' AS budget, i.reconciliation->>'inputDebitAtoms' AS debit,
            i.reconciliation->>'outputCreditAtoms' AS credit, i.reconciliation->>'slot' AS slot
          FROM debro_transactions.intents i
          WHERE i.id = ${fundingId} AND i.user_id = ${owner.userId} AND i.wallet = ${owner.wallet}
            AND i.canary_policy = ${policy.version} AND i.approval #>> '{terms,leg,kind}' = 'funding'
            AND i.approval #>> '{terms,policyCommitment}' = ${digest(policy)}
            AND i.status = 'finalized' AND i.reconciliation->>'partial' IS NULL
            AND EXISTS (SELECT 1 FROM debro_transactions.canary_approval_seals s
              WHERE s.review_id = i.canary_review_id AND s.intent_id = i.id AND s.commitment = i.payload_hash)
            AND NOT EXISTS (
              SELECT 1 FROM debro_transactions.intents child WHERE child.approval #>> '{terms,leg,fundingId}' = i.id::text
                AND (child.attempt_id IS NOT NULL OR child.status <> 'expired')
            )
        `;
        if (!row || !u64(row.debit) || !u64(row.credit) || !u64(row.slot) || u64(row.debit) >= u64(row.budget)) throw new Error("investment-continuation-unavailable");
        return { fundingId, totalBudgetAtoms: row.budget, remainingAtoms: String(u64(row.budget) - u64(row.debit)),
          fundingEvidence: { debitAtoms: row.debit, creditLamports: row.credit, slot: row.slot } };
      });
    },
    async cancelContinuation(owner: Pick<Owner, "userId" | "wallet">, fundingId: string) {
      const at = now();
      return sql.begin(async tx => {
        await tx`SELECT pg_advisory_xact_lock(38142097, hashtext(${owner.userId}))`;
        // Lock the funding parent first, then its live child, and authenticate
        // both against their append-only consent before any mutation.
        const [funding] = await tx<(ConsentRow & { status: IntentStatus; reservation: string })[]>`
          SELECT i.id, i.canary_review_id, i.payload_hash, i.approval, i.effect_commitment, i.account_commitment,
            i.expires_at_ms, i.bounds, r.format, r.payload, r.commitment, i.status, i.reservation
          FROM debro_transactions.intents i JOIN debro_transactions.canary_reviews r ON i.canary_review_id = r.id
          WHERE i.id = ${fundingId} AND i.user_id = ${owner.userId} AND i.wallet = ${owner.wallet}
            AND i.approval #>> '{terms,leg,kind}' = 'funding'
          FOR UPDATE OF i
        `;
        if (!funding || funding.status !== "finalized" || funding.reservation !== "settled" ||
            !(await verifyStoredConsent(tx, funding))) {
          throw new Error("investment-continuation-unavailable");
        }
        const [child] = await tx<(ConsentRow & { status: IntentStatus; reservation: string;
          attempt_id: string | null; signature: string | null; submission_at_ms: string | null })[]>`
          SELECT i.id, i.canary_review_id, i.payload_hash, i.approval, i.effect_commitment, i.account_commitment,
            i.expires_at_ms, i.bounds, r.format, r.payload, r.commitment, i.status, i.reservation, i.attempt_id,
            i.signature, i.submission_at_ms
          FROM debro_transactions.intents i JOIN debro_transactions.canary_reviews r ON i.canary_review_id = r.id
          WHERE i.approval #>> '{terms,leg,fundingId}' = ${fundingId} AND i.user_id = ${owner.userId}
            AND i.wallet = ${owner.wallet} AND (i.attempt_id IS NOT NULL OR i.status <> 'expired')
          FOR UPDATE OF i
        `;
        if (child) {
          if (!["prepared", "signing", "expired"].includes(child.status) ||
              child.attempt_id !== null || child.signature !== null || child.submission_at_ms !== null) {
            throw new Error("investment-already-submitted");
          }
          if (child.status !== "expired") {
            if (child.reservation !== "held" || !(await verifyStoredConsent(tx, child))) {
              throw new Error("changed-canary-approval");
            }
            const [released] = await tx`
              UPDATE debro_transactions.intents SET status = 'expired', reservation = 'released',
                updated_at_ms = greatest(updated_at_ms, ${at}), reconciliation = ${tx.json({ kind: "declined", observedAt: at })}
              WHERE id = ${child.id} AND reservation = 'held' AND attempt_id IS NULL AND signature IS NULL
                AND submission_at_ms IS NULL AND status IN ('prepared', 'signing')
              RETURNING id
            `;
            if (!released) throw new Error("investment-continuation-unavailable");
          } else if (child.reservation === "held") {
            // Expiry uses the same consent-before-release rule as admission.
            if (!(await releaseUnclaimed(tx, [child.id], at)).has(child.id)) {
              throw new Error("unresolved-canary-campaign");
            }
          }
        }
        const [declined] = await tx`
          UPDATE debro_transactions.intents SET reconciliation = reconciliation || '{"partial":true}'::jsonb
          WHERE id = ${fundingId} AND status = 'finalized' AND reservation = 'settled'
          RETURNING id
        `;
        if (!declined) throw new Error("investment-continuation-unavailable");
        return { status: "partial-completion" as const };
      });
    },
    async settle(operationId: string, attemptId: string, priorSignature: string | null, reportedSignature: string | null,
      target: RecoveryTarget, revision: number,
      reconciliation: { kind: "finalized-success" | "finalized-failure"; signature: string; slot: string;
        inputDebitAtoms?: string; outputCreditAtoms?: string; userNetworkLamports?: string; userSetupLamports?: string }) {
      const at = now();
      return sql.begin(async tx => {
        const [checkpoint] = await tx`
          SELECT revision FROM debro_transactions.canary_recovery
          WHERE environment = ${environment} AND id = ${operationId} AND target_commitment = ${digest(target)}
            AND revision = ${revision} AND progress->>'status' IN ('searching', 'scanned')
          FOR UPDATE
        `;
        if (!checkpoint) return false;
        // The terminal write re-verifies immutable consent and the recovery
        // target under the same lock/CAS protocol as the checkpoint.
        const [consent] = await tx<{ id: string; payload_hash: string; approval: Record<string, unknown> | null;
          message_commitment: string; effect_commitment: string; account_commitment: string; expires_at_ms: string; bounds: unknown;
          canary_review_id: string; format: "current-v2" | "legacy"; payload: StoredReview["payload"];
          review_commitment: string; legacy_checkpoint: unknown; wallet: string; signer_slots: (string | null)[] | null;
          checkpoint_commitment: string | null; checkpoint_revision: number | null }[]>`
          SELECT i.id, i.payload_hash, i.approval, i.message_commitment, i.effect_commitment, i.account_commitment, i.expires_at_ms, i.bounds,
            i.canary_review_id, i.wallet, i.signer_slots, r.format, r.payload, r.commitment AS review_commitment,
            p.original_checkpoint AS legacy_checkpoint, p.checkpoint_commitment, p.checkpoint_revision
          FROM debro_transactions.intents i JOIN debro_transactions.canary_reviews r ON i.canary_review_id = r.id
          LEFT JOIN debro_transactions.canary_legacy_provenance p ON p.operation_id = i.id
          WHERE i.id = ${operationId}
          FOR UPDATE OF i
        `;
        if (!consent) return false;
        if (target.wallet !== consent.wallet) return false;
        if (consent.format === "legacy") {
          // The Owner-authenticated checkpoint is the authority. Compare its
          // canonical commitment, not an order-sensitive JSON digest.
          const expected = consent.checkpoint_commitment
            ?? (consent.legacy_checkpoint == null ? null : canonicalDigest(consent.legacy_checkpoint));
          if (expected === null || expected !== canonicalDigest(target)) return false;
          if (consent.checkpoint_revision !== null && consent.checkpoint_revision !== revision) return false;
        } else {
          const terms = consent.approval && typeof consent.approval.terms === "object"
            ? consent.approval.terms as Record<string, unknown> : null;
          if (!terms || !consent.approval) return false;
          // The RPC-supplied target must describe the exact approved packet and
          // the claimed signer slots, not merely itself.
          if (target.originalTransaction !== consent.payload.transaction) return false;
          if (JSON.stringify(target.submittedSlots) !== JSON.stringify(consent.signer_slots)) return false;
          if (!("messageCommitment" in target) || target.messageCommitment !== consent.message_commitment ||
              target.balanceEffectCommitment !== consent.effect_commitment) return false;
          const expected = consent.payload.execution?.verified.settlement;
          if (Boolean(target.managed) !== Boolean(expected?.managed) ||
              Boolean(target.transfer) !== Boolean(expected?.transfer)) return false;
          if (target.managed) {
            // Authenticate the whole managed target against the frozen review,
            // not against its own checkpoint or mutable intent fields.
            if (!expected?.managed ||
                canonicalDigest(target.managed) !== canonicalDigest(expected.managed) ||
                canonicalDigest(target.lookupTables ?? []) !== canonicalDigest(expected.lookupTables ?? []) ||
                !("cpiCommitment" in target) || target.cpiCommitment !== expected.cpiCommitment ||
                !("feeLamports" in target) || target.feeLamports !== expected.feeLamports) return false;
          } else if (target.transfer) {
            if (!expected?.transfer ||
                canonicalDigest(target.transfer) !== canonicalDigest(expected.transfer)) return false;
          }
          verifyApprovalSeal(projectionInput({ id: consent.canary_review_id, commitment: consent.review_commitment,
            payload: consent.payload } as StoredReview, consent.id, terms, consent.approval.origin, consent.effect_commitment,
            consent.account_commitment, Number(consent.expires_at_ms), consent.bounds), await approvalSeal(tx, consent.canary_review_id));
        }
        const [updated] = await tx`
          UPDATE debro_transactions.intents SET status = ${reconciliation.kind === "finalized-success" ? "finalized" : "failed"},
            reservation = 'settled', settled_day = ${isoDay(at)},
            signature = ${reconciliation.signature}, reconciliation = ${tx.json(reconciliation)}, updated_at_ms = greatest(updated_at_ms, ${at})
          WHERE id = ${operationId} AND attempt_id = ${attemptId} AND canary_policy IS NOT NULL AND status = 'pending'
            AND signature IS NOT DISTINCT FROM ${priorSignature}::text
            AND (provider_outcome->>'signature') IS NOT DISTINCT FROM ${reportedSignature}::text
            AND (signature IS NULL OR signature = ${reconciliation.signature}
              OR (signer_slots->>0 IS NULL AND reconciliation IS NULL AND signature = provider_outcome->>'signature'))
          RETURNING id
        `;
        if (!updated) return false;
        await tx`
          INSERT INTO debro_transactions.canary_finalized_receipts (environment, operation_id, attempt_id, signature, slot,
            state, input_debit, output_credit, user_network_lamports, user_setup_lamports, reconciliation, recorded_at_ms)
          VALUES (${environment}, ${operationId}, ${attemptId}, ${reconciliation.signature}, ${reconciliation.slot},
            ${reconciliation.kind}, ${reconciliation.inputDebitAtoms ?? null}, ${reconciliation.outputCreditAtoms ?? null},
            ${reconciliation.userNetworkLamports ?? null}, ${reconciliation.userSetupLamports ?? null},
            ${tx.json(reconciliation)}, ${at})
        `;
        await tx`
          UPDATE debro_transactions.canary_recovery SET revision = revision + 1
          WHERE environment = ${environment} AND id = ${operationId}
        `;
        return true;
      });
    },
    async recoveryProgress(id: string, target: RecoveryTarget) {
      const commitment = digest(target);
      await sql`
        INSERT INTO debro_transactions.canary_recovery (environment, id, target_commitment, progress)
        VALUES (${environment}, ${id}, ${commitment}, ${sql.json(initialRecoveryProgress)})
        ON CONFLICT (environment, id) DO NOTHING
      `;
      const [row] = await sql<{ revision: number; progress: RecoveryProgress }[]>`
        SELECT revision, progress FROM debro_transactions.canary_recovery
        WHERE environment = ${environment} AND id = ${id} AND target_commitment = ${commitment}
      `;
      if (!row) throw new Error("recovery-target-conflict");
      return row;
    },
    async checkpointRecovery(id: string, target: RecoveryTarget, revision: number, progress: RecoveryProgress) {
      const [row] = await sql`
        UPDATE debro_transactions.canary_recovery SET revision = revision + 1, progress = ${sql.json(progress)}
        WHERE environment = ${environment} AND id = ${id} AND target_commitment = ${digest(target)}
          AND revision = ${integer(revision, 0)}
          AND NOT EXISTS (SELECT 1 FROM debro_transactions.intents i WHERE i.id = ${id}
            AND (i.attempt_id IS NULL OR NOT (EXISTS (SELECT 1 FROM debro_transactions.canary_approval_seals s
                WHERE s.review_id = i.canary_review_id AND s.intent_id = i.id AND s.commitment = i.payload_hash)
              OR EXISTS (SELECT 1 FROM debro_transactions.canary_legacy_provenance p WHERE p.operation_id = i.id))))
        RETURNING revision
      `;
      return Boolean(row);
    },
  };
}
