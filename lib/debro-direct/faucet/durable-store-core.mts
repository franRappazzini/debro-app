/**
 * PostgreSQL-backed claim store implementation.
 *
 * All reservation paths go through `reserve`, which performs one transaction:
 * lock the singleton row, read the ledger under that lock, reuse the existing
 * pure policy decision, and insert a single pending claim. Preparation,
 * expiration and finalization use the same lock across quota windows.
 * The environment-facing wrappers (`database.mts`, `durable-store.mts`) are
 * `server-only` and never expose a URL or a row to client code.
 */

import {
  CLAIM_WINDOW_MS,
  DEFAULT_CLAIM_POLICY,
  evaluateClaim,
  isValidClaimRequest,
  type ClaimDenyReason,
  type ClaimPolicy,
  type ClaimQuotaState,
  type ClaimRecord,
  type ClaimRequest,
  type ClaimStore,
} from "./policy.mts";
import type { FaucetSql } from "./database-config.mts";
import type { TransactionSql } from "postgres";

export type ReservationResult =
  | { readonly kind: "reserved"; readonly record: ClaimRecord }
  | { readonly kind: "replay"; readonly record: ClaimRecord }
  | { readonly kind: "denied"; readonly reason: ClaimDenyReason };

export interface PreparedPayout {
  readonly signature: string;
  readonly messageHash: string;
  readonly blockhash: string;
  readonly lastValidBlockHeight: string;
}

type PayoutOutcome = "confirmed" | "failed";

export interface PayoutAttempt extends PreparedPayout {
  readonly state: "prepared" | "submitted" | PayoutOutcome;
  readonly preparedAt: number;
  readonly submittedAt: number | null;
  readonly finishedAt: number | null;
}

export interface DurableClaimStore extends ClaimStore {
  reserve(request: ClaimRequest): Promise<ReservationResult>;
  find(idempotencyKey: string): Promise<ClaimRecord | null>;
  findPayout(key: string): Promise<PayoutAttempt | null>;
  /** The caller must verify the session and wallet before recovering a claim. */
  findRecoverableClaim(wallet: string, userId: string): Promise<ClaimRecord | null>;
  expireUnpreparedPayout(key: string): Promise<boolean>;
  /** Only a true result authorizes the caller to submit this signature once. */
  preparePayout(key: string, attempt: PreparedPayout): Promise<boolean>;
  markPayoutSubmitted(key: string, signature: string): Promise<void>;
  /** Requires authoritative finalized evidence. The first terminal write wins. */
  finishPayout(key: string, signature: string, outcome: PayoutOutcome): Promise<void>;
  close(): Promise<void>;
}

interface ClaimRow {
  idempotency_key: string;
  privy_user_id: string;
  wallet_address: string;
  status: "pending" | "confirmed" | "failed";
  transaction_signature: string | null;
  created_at: Date | string;
}

interface ClaimQuotaRow extends ClaimRow {
  unresolved: boolean;
  confirmed_at: Date | null;
}

interface PayoutRow {
  signature: string;
  message_hash: string;
  blockhash: string;
  last_valid_block_height: string;
  state: PayoutAttempt["state"];
  prepared_at: Date;
  submitted_at: Date | null;
  finished_at: Date | null;
}

function toRecord(row: ClaimRow): ClaimRecord {
  return {
    idempotencyKey: row.idempotency_key,
    wallet: row.wallet_address,
    userId: row.privy_user_id,
    createdAt: new Date(row.created_at).getTime(),
    status: row.status,
    signature: row.transaction_signature,
  };
}

async function lockReservations(tx: TransactionSql): Promise<void> {
  const lock = await tx`SELECT id FROM debro_direct.faucet_claim_lock WHERE id = 1 FOR UPDATE`;
  if (lock.length !== 1) throw new Error("faucet claim lock row is missing");
}

async function lockClaim(tx: TransactionSql, key: string): Promise<ClaimRow | undefined> {
  const [claim] = await tx<ClaimRow[]>`
    SELECT idempotency_key, privy_user_id, wallet_address, status,
           transaction_signature, created_at
    FROM debro_direct.faucet_claims
    WHERE idempotency_key = ${key}
    FOR UPDATE
  `;
  return claim;
}

async function expireUnsignedReservations(
  tx: TransactionSql,
  now: number,
  scope: { key: string } | { beforeReservingKey: string },
): Promise<number> {
  const eligible = "key" in scope
    ? tx`claim.idempotency_key = ${scope.key}`
    : tx`NOT EXISTS (
        SELECT 1 FROM debro_direct.faucet_claims WHERE idempotency_key = ${scope.beforeReservingKey}
      )`;
  const result = await tx`
    UPDATE debro_direct.faucet_claims AS claim
    SET status = 'failed', updated_at = ${new Date(now).toISOString()}
    WHERE claim.status = 'pending' AND claim.transaction_signature IS NULL
      AND claim.created_at <= ${new Date(now - CLAIM_WINDOW_MS).toISOString()}
      AND NOT EXISTS (
        SELECT 1 FROM debro_direct.faucet_payout_attempts AS attempt
        WHERE attempt.idempotency_key = claim.idempotency_key
      )
      AND ${eligible}
  `;
  return result.count;
}

/**
 * Build the durable adapter from an already-configured client. Callers must
 * supply the client; this function never reads process.env and never falls
 * back to process memory when a query fails. Production uses the same
 * database clock after acquiring the locks regardless of which server
 * handles the request. The clock can be injected for deterministic tests.
 */
export function createPostgresClaimStore(
  sql: FaucetSql,
  policy: ClaimPolicy = DEFAULT_CLAIM_POLICY,
  clock?: () => number,
): DurableClaimStore {
  async function decisionTime(client: FaucetSql | TransactionSql): Promise<number> {
    if (clock) return clock();
    const [row] = await client<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
    return row!.now.getTime();
  }

  async function find(key: string): Promise<ClaimRecord | null> {
    const rows = await sql<ClaimRow[]>`
      SELECT idempotency_key, privy_user_id, wallet_address, status,
             transaction_signature, created_at
      FROM debro_direct.faucet_claims
      WHERE idempotency_key = ${key}
    `;
    return rows.length === 0 ? null : toRecord(rows[0]!);
  }

  async function findPayout(key: string): Promise<PayoutAttempt | null> {
    const [row] = await sql<PayoutRow[]>`
      SELECT signature, message_hash, blockhash, last_valid_block_height,
             state, prepared_at, submitted_at, finished_at
      FROM debro_direct.faucet_payout_attempts
      WHERE idempotency_key = ${key}
    `;
    if (!row) return null;
    return {
      signature: row.signature,
      messageHash: row.message_hash,
      blockhash: row.blockhash,
      lastValidBlockHeight: row.last_valid_block_height,
      state: row.state,
      preparedAt: row.prepared_at.getTime(),
      submittedAt: row.submitted_at?.getTime() ?? null,
      finishedAt: row.finished_at?.getTime() ?? null,
    };
  }

  async function findRecoverableClaim(wallet: string, userId: string): Promise<ClaimRecord | null> {
    const now = await decisionTime(sql);
    const [row] = await sql<ClaimRow[]>`
      SELECT claim.idempotency_key, claim.privy_user_id, claim.wallet_address, claim.status,
             claim.transaction_signature, claim.created_at,
             (claim.transaction_signature IS NOT NULL OR attempt.idempotency_key IS NOT NULL) AS unresolved
      FROM debro_direct.faucet_claims AS claim
      LEFT JOIN debro_direct.faucet_payout_attempts AS attempt USING (idempotency_key)
      WHERE claim.wallet_address = ${wallet} AND claim.privy_user_id = ${userId}
        AND claim.status = 'pending'
        AND (claim.transaction_signature IS NOT NULL OR attempt.idempotency_key IS NOT NULL
             OR (claim.created_at > ${new Date(now - CLAIM_WINDOW_MS).toISOString()}
                 AND claim.created_at <= ${new Date(now).toISOString()}))
      ORDER BY unresolved DESC, claim.created_at DESC, claim.idempotency_key DESC
      LIMIT 1
    `;
    return row ? toRecord(row) : null;
  }

  async function reserve(request: ClaimRequest): Promise<ReservationResult> {
    // One transaction for the whole decision. The lock is held until commit,
    // so concurrent reservations cannot observe the same stale snapshot.
    return sql.begin(async (tx) => {
      await lockReservations(tx);
      const serverNow = await decisionTime(tx);
      const serverRequest = { ...request, now: serverNow };
      if (!isValidClaimRequest(serverRequest)) return { kind: "denied", reason: "invalid-request" };
      await expireUnsignedReservations(tx, serverNow, { beforeReservingKey: request.idempotencyKey });

      const rows = await tx<ClaimQuotaRow[]>`
        SELECT claim.idempotency_key, claim.privy_user_id, claim.wallet_address, claim.status,
               claim.transaction_signature, claim.created_at,
               (claim.status = 'pending' AND
                (claim.transaction_signature IS NOT NULL OR attempt.idempotency_key IS NOT NULL)) AS unresolved,
               CASE WHEN attempt.state = 'confirmed' THEN attempt.finished_at END AS confirmed_at
        FROM debro_direct.faucet_claims AS claim
        LEFT JOIN debro_direct.faucet_payout_attempts AS attempt USING (idempotency_key)
      `;
      // A fresh lookup derived from this locked snapshot; no in-memory store.
      const quotaState: Record<string, ClaimQuotaState> = Object.create(null) as Record<string, ClaimQuotaState>;
      for (const row of rows) {
        quotaState[row.idempotency_key] = {
          unresolved: row.unresolved,
          confirmedAt: row.confirmed_at?.getTime() ?? null,
        };
      }
      const decision = evaluateClaim(serverRequest, rows.map(toRecord), policy, quotaState);
      if (decision.kind === "replay") return { kind: "replay" as const, record: decision.record };
      if (decision.kind === "deny") return { kind: "denied" as const, reason: decision.reason };

      const timestamp = new Date(serverNow).toISOString();
      // Replays and conflicts are resolved by the locked read above. Any
      // insert failure propagates and rolls back the transaction: fail closed.
      await tx`
        INSERT INTO debro_direct.faucet_claims
          (idempotency_key, privy_user_id, wallet_address, status, created_at, updated_at)
        VALUES
          (${request.idempotencyKey}, ${request.userId}, ${request.wallet}, 'pending',
           ${timestamp}, ${timestamp})
      `;
      return {
        kind: "reserved" as const,
        record: {
          idempotencyKey: request.idempotencyKey,
          wallet: request.wallet,
          userId: request.userId,
          createdAt: serverNow,
          status: "pending" as const,
          signature: null,
        },
      };
    });
  }

  async function preparePayout(key: string, attempt: PreparedPayout): Promise<boolean> {
    return sql.begin(async (tx) => {
      // The reservation mutex orders an old preparation against a new claim
      // to the same wallet. Sample the clock only after acquiring both locks.
      await lockReservations(tx);
      const claim = await lockClaim(tx, key);
      if (!claim || claim.status !== "pending" || claim.transaction_signature !== null) return false;
      const now = await decisionTime(tx);
      const age = now - new Date(claim.created_at).getTime();
      if (!Number.isFinite(age) || age < 0 || age >= CLAIM_WINDOW_MS) return false;
      // A preexisting reservation cannot bypass a payout hold or a confirmation
      // recorded after it was reserved. The original claim's journal also wins here.
      const holds = await tx`
        SELECT 1 FROM debro_direct.faucet_claims AS other
        LEFT JOIN debro_direct.faucet_payout_attempts AS attempt USING (idempotency_key)
        WHERE other.wallet_address = ${claim.wallet_address} AND (
          (other.status = 'pending' AND
           (other.transaction_signature IS NOT NULL OR attempt.idempotency_key IS NOT NULL))
          OR (attempt.state = 'confirmed' AND attempt.finished_at >= ${claim.created_at})
        )
        LIMIT 1
      `;
      if (holds.length !== 0) return false;

      const result = await tx`
        INSERT INTO debro_direct.faucet_payout_attempts
          (idempotency_key, signature, message_hash, blockhash, last_valid_block_height, prepared_at)
        VALUES (${key}, ${attempt.signature}, ${attempt.messageHash}, ${attempt.blockhash},
                ${attempt.lastValidBlockHeight}, ${new Date(now).toISOString()})
        ON CONFLICT DO NOTHING
      `;
      return result.count === 1;
    });
  }

  async function expireUnpreparedPayout(key: string): Promise<boolean> {
    return sql.begin(async (tx) => {
      await lockReservations(tx);
      const now = await decisionTime(tx);
      return await expireUnsignedReservations(tx, now, { key }) === 1;
    });
  }

  async function markPayoutSubmitted(key: string, signature: string): Promise<void> {
    const timestamp = clock ? new Date(clock()).toISOString() : null;
    await sql`
      UPDATE debro_direct.faucet_payout_attempts
      SET state = 'submitted', submitted_at = COALESCE(${timestamp}::timestamptz, clock_timestamp())
      WHERE idempotency_key = ${key} AND signature = ${signature} AND state = 'prepared'
    `;
  }

  async function finishPayout(key: string, signature: string, outcome: PayoutOutcome): Promise<void> {
    await sql.begin(async (tx) => {
      await lockReservations(tx);
      const claim = await lockClaim(tx, key);
      if (!claim || claim.status !== "pending") return;
      const timestamp = clock ? new Date(clock()).toISOString() : null;
      const [terminal] = await tx<{ finished_at: string }[]>`
        UPDATE debro_direct.faucet_payout_attempts
        SET state = ${outcome}, finished_at = COALESCE(${timestamp}::timestamptz, clock_timestamp())
        WHERE idempotency_key = ${key} AND signature = ${signature}
          AND state IN ('prepared', 'submitted')
        RETURNING finished_at::text AS finished_at
      `;
      if (!terminal) return;

      const updated = await tx`
        UPDATE debro_direct.faucet_claims
        SET status = ${outcome}, transaction_signature = ${signature},
            updated_at = ${terminal.finished_at}::text::timestamptz
        WHERE idempotency_key = ${key}
      `;
      if (updated.count !== 1) throw new Error("faucet claim finalization failed");
    });
  }

  async function update(record: ClaimRecord): Promise<void> {
    await sql.begin(async (tx) => {
      await lockReservations(tx);
      const key = record.idempotencyKey;
      if (!await lockClaim(tx, key)) throw new Error("faucet claim not found");
      // This statement runs after the claim lock is acquired, so it sees any
      // preparation committed while the update was waiting for that lock.
      const timestamp = clock ? new Date(clock()).toISOString() : null;
      const result = await tx`
        UPDATE debro_direct.faucet_claims
        SET status = ${record.status}, transaction_signature = ${record.signature},
            updated_at = COALESCE(${timestamp}::timestamptz, clock_timestamp())
        WHERE idempotency_key = ${key} AND status = 'pending'
          AND (transaction_signature IS NULL OR transaction_signature = ${record.signature})
          AND NOT EXISTS (
          SELECT 1 FROM debro_direct.faucet_payout_attempts WHERE idempotency_key = ${key}
        )
      `;
      if (result.count !== 1) throw new Error("faucet claim has a payout attempt or cannot be updated");
    });
  }

  return {
    async list() {
      const rows = await sql<ClaimRow[]>`
        SELECT idempotency_key, privy_user_id, wallet_address, status,
               transaction_signature, created_at
        FROM debro_direct.faucet_claims
        ORDER BY created_at, idempotency_key
      `;
      return rows.map(toRecord);
    },

    find,

    findPayout,

    findRecoverableClaim,
    expireUnpreparedPayout,

    reserve,

    preparePayout,

    markPayoutSubmitted,

    finishPayout,

    /**
     * ClaimStore compatibility adapter. It delegates to the same locked
     * reservation path, so a caller can never bypass policy with a direct
     * insert. Status and signature are ignored on insert.
     */
    async insertIfAbsent(record) {
      const result = await reserve({
        wallet: record.wallet,
        userId: record.userId,
        idempotencyKey: record.idempotencyKey,
        now: record.createdAt,
      });
      return result.kind === "reserved" ? result.record : null;
    },

    update,

    async close() {
      await sql.end();
    },
  };
}
