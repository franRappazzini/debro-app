import { randomUUID } from "node:crypto";
import { address, getBase58Decoder } from "@solana/kit";
import type { Sql } from "postgres";
import { integer, u64 } from "./amounts.mts";
import type { TransactionIntent } from "./intent.mts";
import type { ExecuteResult, OrderRequest, OrderResult } from "./jupiter-adapter.mts";
import { prepareOfflineJupiterIntent, type FixtureEconomics } from "./jupiter-economics.mts";
import { accountCommitment, digest, effectCommitment, verifyReconciliation, type NormalizedReconciliation, type ReconciliationSource } from "./reconciliation.mts";
import { decodeTransactionBase64, validateWalletSignature } from "./wire.mts";

export interface TransactionOwner {
  readonly userId: string;
  readonly wallet: string;
}

export type OfflinePreparation = {
  readonly request: OrderRequest;
  readonly result: Extract<OrderResult, { kind: "transaction" }>;
  readonly evidence: Omit<FixtureEconomics, "dailyUsage">;
};

export interface FixtureApproval extends TransactionOwner {
  readonly intentId: string;
  readonly chain: "solana:mainnet";
  readonly providerRequestId: string;
  readonly messageCommitment: string;
}

type Bounds = Pick<TransactionIntent, "inputMint" | "outputMint" | "inputAtoms" | "quotedOutputAtoms" |
  "minimumOutputAtoms" | "slippageBps" | "maxPriceImpactBps" | "fees" | "blockhash" | "lastValidBlockHeight"> &
  { readonly maximumOutputAtoms: string };

interface Row {
  id: string;
  user_id: string;
  wallet: string;
  network: "mainnet";
  provider_request_id: string;
  status: TransactionIntent["status"];
  message_commitment: string;
  payload_hash: string;
  effect_commitment: string;
  account_commitment: string;
  bounds: Bounds;
  created_at_ms: string;
  updated_at_ms: string;
  expires_at_ms: string;
  reservation: "held" | "settled" | "released";
  exposure_microdollars: string;
  signature: string | null;
  attempt_id: string | null;
  submission_at_ms: string | null;
  provider_outcome: ExecuteResult | null;
  reconciliation: NormalizedReconciliation | null;
}

function publicRecord(row: Row) {
  const intent: TransactionIntent = {
    id: row.id, userId: row.user_id, wallet: row.wallet, network: row.network, operation: "swap",
    inputMint: row.bounds.inputMint, outputMint: row.bounds.outputMint, inputAtoms: row.bounds.inputAtoms,
    quotedOutputAtoms: row.bounds.quotedOutputAtoms, minimumOutputAtoms: row.bounds.minimumOutputAtoms,
    slippageBps: row.bounds.slippageBps, maxPriceImpactBps: row.bounds.maxPriceImpactBps, fees: row.bounds.fees,
    blockhash: row.bounds.blockhash, lastValidBlockHeight: row.bounds.lastValidBlockHeight,
    providerRequestId: row.provider_request_id, messageCommitment: row.message_commitment, status: row.status,
    createdAt: Number(row.created_at_ms), updatedAt: Number(row.updated_at_ms), expiresAt: Number(row.expires_at_ms),
  };
  return { intent, signature: row.signature, attemptId: row.attempt_id, reservation: row.reservation,
    exposureMicrodollars: row.exposure_microdollars, reconciliation: row.reconciliation, providerOutcome: row.provider_outcome };
}

function utcDay(ms: number) {
  return new Date(ms).toISOString().slice(0, 10);
}

function payloadHash(preparation: OfflinePreparation) {
  const { request, result: { order } } = preparation;
  return digest([
    request.inputMint, request.outputMint, request.inputAtoms, request.taker,
    request.maxSlippageBps, request.maxPriceImpactBps, request.customSlippageBps ?? null,
    order.router, order.requestId, order.transaction, order.inputMint, order.outputMint, order.inputAtoms,
    order.outputAtoms, order.minimumOutputAtoms, order.taker, order.slippageBps, order.priceImpactBps,
    order.expiresAt, order.lastValidBlockHeight, order.maker, order.quoteId,
    order.fees.mint, order.fees.bps, order.fees.platformAtoms, order.fees.signatureLamports,
    order.fees.priorityLamports, order.fees.rentLamports, order.fees.sponsored,
  ]);
}

function verifyApproval(row: Row, approval: FixtureApproval) {
  if (approval.userId !== row.user_id || approval.wallet !== row.wallet || approval.intentId !== row.id ||
      approval.chain !== "solana:mainnet" || approval.providerRequestId !== row.provider_request_id ||
      approval.messageCommitment !== row.message_commitment) throw new Error("invalid-transaction-approval");
}

function requireRow(row: Row | undefined) {
  if (!row) throw new Error("transaction-unavailable");
  return row;
}

/** Server-owned database and clock. No connections or migrations are opened implicitly. */
export class TransactionRepository {
  readonly #sql: Sql;
  readonly #clock: () => number;

  constructor(sql: Sql, clock: () => number = Date.now) {
    this.#sql = sql;
    this.#clock = clock;
  }

  now() {
    return integer(this.#clock(), 0, 8_640_000_000_000_000);
  }

  async #load(owner: TransactionOwner, id: string) {
    const [row] = await this.#sql<Row[]>`
      SELECT * FROM debro_transactions.intents WHERE id = ${id}
        AND user_id = ${owner.userId} AND wallet = ${owner.wallet}
    `;
    return requireRow(row);
  }

  async get(owner: TransactionOwner, id: string) {
    return publicRecord(await this.#load(owner, id));
  }

  async reserve(owner: TransactionOwner, idempotencyKey: string, preparation: OfflinePreparation) {
    if (!owner.userId || !/^[A-Za-z0-9_-]{1,128}$/u.test(idempotencyKey)) throw new Error("invalid-reservation-request");
    address(owner.wallet);
    owner = { ...owner };
    preparation = structuredClone(preparation);
    const sql = this.#sql;
    const hash = payloadHash(preparation);
    return sql.begin(async tx => {
      // Serialize a user's aggregate across every wallet and UTC day.
      await tx`SELECT pg_advisory_xact_lock(38142097, hashtext(${owner.userId}))`;
      const [prior] = await tx<Row[]>`
        SELECT * FROM debro_transactions.intents WHERE user_id = ${owner.userId} AND idempotency_key = ${idempotencyKey}
      `;
      if (prior) {
        if (prior.wallet !== owner.wallet || prior.payload_hash !== hash) throw new Error("idempotency-conflict");
        return publicRecord(prior);
      }
      const now = this.now();
      const day = utcDay(now);
      const [{ used }] = await tx<{ used: string }[]>`
        SELECT coalesce(sum(exposure_microdollars), 0)::text AS used FROM debro_transactions.intents
        WHERE user_id = ${owner.userId} AND
          (reservation = 'held' OR (reservation = 'settled' AND (reserved_day = ${day} OR settled_day = ${day})))
      `;
      const id = randomUUID();
      const checked = await this.#check(owner, id, preparation, now, used);
      const { intent, maximumOutputAtoms, exposureMicrodollars } = checked;
      const bounds: Bounds = {
        inputMint: intent.inputMint, outputMint: intent.outputMint, inputAtoms: intent.inputAtoms,
        quotedOutputAtoms: intent.quotedOutputAtoms, minimumOutputAtoms: intent.minimumOutputAtoms, maximumOutputAtoms,
        slippageBps: intent.slippageBps, maxPriceImpactBps: intent.maxPriceImpactBps, fees: intent.fees,
        blockhash: intent.blockhash, lastValidBlockHeight: intent.lastValidBlockHeight,
      };
      const boundary = this.now();
      if (boundary < now || boundary >= intent.expiresAt) throw new Error("expired-transaction-evidence");
      const [row] = await tx<Row[]>`
        INSERT INTO debro_transactions.intents (id, user_id, wallet, network, idempotency_key, provider_request_id,
          payload_hash, message_commitment, effect_commitment, account_commitment, bounds, status, created_at_ms, updated_at_ms,
          expires_at_ms, exposure_microdollars, reserved_day, reservation)
        VALUES (${id}, ${owner.userId}, ${owner.wallet}, ${intent.network}, ${idempotencyKey}, ${intent.providerRequestId},
          ${hash}, ${intent.messageCommitment}, ${effectCommitment(preparation.evidence.simulation)},
          ${accountCommitment(preparation.evidence.simulation.before)},
          ${tx.json({ ...bounds, fees: bounds.fees.map(fee => ({ ...fee })) })}, 'prepared', ${now}, ${boundary},
          ${intent.expiresAt}, ${exposureMicrodollars}, ${day}, 'held')
        RETURNING *
      `;
      return publicRecord(row);
    });
  }

  #check(owner: TransactionOwner, id: string, preparation: OfflinePreparation, now: number, used: string) {
    return prepareOfflineJupiterIntent({
      id, ...owner, network: "mainnet", now, request: preparation.request, result: preparation.result,
      evidence: { ...preparation.evidence, dailyUsage: { userId: owner.userId, utcDay: utcDay(now), microdollars: used } },
    });
  }

  async #validate(owner: TransactionOwner, id: string, approval: FixtureApproval, preparation: OfflinePreparation,
    requiredStatus: "prepared" | "signing") {
    const row = await this.#load(owner, id);
    if (row.status !== requiredStatus || row.reservation !== "held") throw new Error("invalid-transaction-transition");
    verifyApproval(row, approval);
    if (payloadHash(preparation) !== row.payload_hash) throw new Error("changed-order-payload");
    const now = this.now();
    if (now < Number(row.updated_at_ms) || now >= Number(row.expires_at_ms)) throw new Error("expired-transaction-evidence");
    const checked = await this.#check(owner, id, preparation, now, "0");
    if (checked.intent.messageCommitment !== row.message_commitment ||
        checked.maximumOutputAtoms !== row.bounds.maximumOutputAtoms ||
        effectCommitment(preparation.evidence.simulation) !== row.effect_commitment ||
        u64(checked.exposureMicrodollars) > u64(row.exposure_microdollars)) throw new Error("changed-economic-evidence");
    return { row, expiresAt: Math.min(checked.intent.expiresAt, Number(row.expires_at_ms)) };
  }

  async beginSigning(owner: TransactionOwner, id: string, approval: FixtureApproval, preparation: OfflinePreparation) {
    owner = { ...owner };
    preparation = structuredClone(preparation);
    approval = { ...approval };
    const { expiresAt } = await this.#validate(owner, id, approval, preparation, "prepared");
    const now = this.now();
    const [row] = await this.#sql<Row[]>`
      UPDATE debro_transactions.intents SET status = 'signing', updated_at_ms = ${now}, expires_at_ms = ${expiresAt}
      WHERE id = ${id} AND user_id = ${owner.userId} AND wallet = ${owner.wallet}
        AND status = 'prepared' AND reservation = 'held' AND updated_at_ms <= ${now}
        AND expires_at_ms > ${now} AND ${expiresAt}::bigint > ${now}
      RETURNING *
    `;
    return publicRecord(requireRow(row));
  }

  async claimSubmission(owner: TransactionOwner, id: string, approval: FixtureApproval, preparation: OfflinePreparation,
    signedTransaction: string) {
    owner = { ...owner };
    preparation = structuredClone(preparation);
    approval = { ...approval };
    const { expiresAt } = await this.#validate(owner, id, approval, preparation, "signing");
    const original = decodeTransactionBase64(preparation.result.order.transaction);
    const signed = decodeTransactionBase64(signedTransaction);
    await validateWalletSignature(original, signed, owner.wallet);
    if (original[0] !== 1) throw new Error("unsupported-additional-signers");
    const signature = getBase58Decoder().decode(signed.subarray(1, 65));
    const now = this.now();
    const attempt = randomUUID();
    const [row] = await this.#sql<Row[]>`
      UPDATE debro_transactions.intents SET status = 'pending', signature = ${signature}, attempt_id = ${attempt},
        submission_at_ms = ${now}, updated_at_ms = ${now}, expires_at_ms = ${expiresAt}
      WHERE id = ${id} AND user_id = ${owner.userId} AND wallet = ${owner.wallet}
        AND status = 'signing' AND reservation = 'held' AND updated_at_ms <= ${now}
        AND expires_at_ms > ${now} AND ${expiresAt}::bigint > ${now}
      RETURNING *
    `;
    return publicRecord(requireRow(row));
  }

  async recordProviderOutcome(owner: TransactionOwner, id: string, attemptId: string, outcome: ExecuteResult) {
    // Whitelist only normalized fields. Provider reports never settle a reservation.
    const detail = outcome.kind === "reported-success" ? {
      kind: outcome.kind, signature: outcome.signature, slot: outcome.slot,
      inputAtoms: outcome.inputAtoms, outputAtoms: outcome.outputAtoms,
    } : outcome.kind === "rejected" ? { kind: outcome.kind, code: outcome.code } :
      { kind: outcome.kind, reason: outcome.reason, ...(outcome.signature ? { signature: outcome.signature } : {}) };
    const now = this.now();
    await this.#sql`
      UPDATE debro_transactions.intents SET provider_outcome = ${this.#sql.json(detail)}, updated_at_ms = ${now}
      WHERE id = ${id} AND user_id = ${owner.userId} AND wallet = ${owner.wallet} AND attempt_id = ${attemptId}
        AND status = 'pending' AND provider_outcome IS NULL AND updated_at_ms <= ${now}
    `;
  }

  async expireUnclaimed(owner: TransactionOwner, id: string) {
    const now = this.now();
    const [row] = await this.#sql<Row[]>`
      UPDATE debro_transactions.intents SET status = 'expired', reservation = 'released', updated_at_ms = ${now},
        reconciliation = ${this.#sql.json({ kind: "unclaimed-expiry", observedAt: now })}
      WHERE id = ${id} AND user_id = ${owner.userId} AND wallet = ${owner.wallet}
        AND status IN ('prepared', 'signing') AND attempt_id IS NULL AND expires_at_ms <= ${now}
      RETURNING *
    `;
    return publicRecord(requireRow(row));
  }

  async reconcile(owner: TransactionOwner, id: string, source: ReconciliationSource) {
    const row = await this.#load(owner, id);
    const { intent } = publicRecord(row);
    const signature = row.signature;
    if (row.status !== "pending" || !signature || row.submission_at_ms === null) throw new Error("no-pending-submission");
    let evidence;
    try {
      evidence = await source({ network: intent.network, signature, messageCommitment: intent.messageCommitment,
        blockhash: intent.blockhash, lastValidBlockHeight: intent.lastValidBlockHeight });
    } catch {
      evidence = { kind: "unavailable" } as const;
    }
    const now = this.now();
    const normalized = await verifyReconciliation({
      intent, signature, submissionAtMs: Number(row.submission_at_ms), effectCommitment: row.effect_commitment,
      accountCommitment: row.account_commitment,
    }, evidence, now);
    const final = normalized.kind === "finalized-success" || normalized.kind === "finalized-failure";
    const expired = normalized.kind === "proven-absent";
    const status = final ? (normalized.kind === "finalized-success" ? "finalized" : "failed") : expired ? "expired" : "pending";
    const reservation = final ? "settled" : expired ? "released" : "held";
    // Carry the full approved exposure into the day finality is observed.
    // The original reservation day is kept for same-day financial accounting.
    const settledDay = final ? utcDay(now) : null;
    if (row.reconciliation?.kind === "confirmed") {
      if (expired) throw new Error("contradictory-finalized-absence");
      if (!("slot" in normalized)) return publicRecord(await this.#load(owner, id));
      if (u64(normalized.slot) < u64(row.reconciliation.slot)) throw new Error("reconciliation-slot-regression");
    }
    const [updated] = await this.#sql<Row[]>`
      UPDATE debro_transactions.intents SET status = ${status}, reservation = ${reservation}, settled_day = ${settledDay},
        reconciliation = ${this.#sql.json(normalized)}, updated_at_ms = ${now}
      WHERE id = ${id} AND user_id = ${owner.userId} AND wallet = ${owner.wallet}
        AND status = 'pending' AND signature = ${signature} AND updated_at_ms <= ${now}
        AND reconciliation IS NOT DISTINCT FROM ${row.reconciliation === null ? null : this.#sql.json(row.reconciliation)}::jsonb
      RETURNING *
    `;
    return publicRecord(requireRow(updated));
  }
}
