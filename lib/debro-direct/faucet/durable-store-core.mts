/**
 * PostgreSQL-backed claim store implementation.
 *
 * All reservation paths go through `reserve`, which performs one transaction:
 * lock the singleton row, read the ledger under that lock, reuse the existing
 * pure policy decision, and insert a single pending claim. Read/update helpers
 * cannot create a reservation. This module contains the only faucet SQL; the
 * environment-facing wrappers (`database.mts`, `durable-store.mts`) are
 * `server-only` and never expose a URL or a row to client code.
 */

import {
  DEFAULT_CLAIM_POLICY,
  evaluateClaim,
  type ClaimDenyReason,
  type ClaimPolicy,
  type ClaimRecord,
  type ClaimRequest,
  type ClaimStore,
} from "./policy.mts";
import type { FaucetSql } from "./database-config.mts";

export type ReservationResult =
  | { readonly kind: "reserved"; readonly record: ClaimRecord }
  | { readonly kind: "replay"; readonly record: ClaimRecord }
  | { readonly kind: "denied"; readonly reason: ClaimDenyReason };

export interface DurableClaimStore extends ClaimStore {
  reserve(request: ClaimRequest): Promise<ReservationResult>;
  find(idempotencyKey: string): Promise<ClaimRecord | null>;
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

/**
 * Build the durable adapter from an already-configured client. Callers must
 * supply the client; this function never reads process.env and never falls
 * back to process memory when a query fails. The clock is injectable for
 * deterministic tests; production uses server time and never trusts a
 * caller-supplied timestamp for cooldown or daily limits.
 */
export function createPostgresClaimStore(
  sql: FaucetSql,
  policy: ClaimPolicy = DEFAULT_CLAIM_POLICY,
  clock: () => number = () => Date.now(),
): DurableClaimStore {
  async function find(key: string): Promise<ClaimRecord | null> {
    const rows = await sql<ClaimRow[]>`
      SELECT idempotency_key, privy_user_id, wallet_address, status,
             transaction_signature, created_at
      FROM debro_direct.faucet_claims
      WHERE idempotency_key = ${key}
    `;
    return rows.length === 0 ? null : toRecord(rows[0]!);
  }

  async function reserve(request: ClaimRequest): Promise<ReservationResult> {
    // One transaction for the whole decision. The lock is held until commit,
    // so concurrent reservations cannot observe the same stale snapshot.
    return sql.begin(async (tx) => {
      const lock = await tx`SELECT id FROM debro_direct.faucet_claim_lock WHERE id = 1 FOR UPDATE`;
      if (lock.length !== 1) throw new Error("faucet claim lock row is missing");

      const rows = await tx<ClaimRow[]>`
        SELECT idempotency_key, privy_user_id, wallet_address, status,
               transaction_signature, created_at
        FROM debro_direct.faucet_claims
      `;
      const serverNow = clock();
      const decision = evaluateClaim({ ...request, now: serverNow }, rows.map(toRecord), policy);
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

  async function update(record: ClaimRecord): Promise<void> {
    const result = await sql`
      UPDATE debro_direct.faucet_claims
      SET status = ${record.status},
          transaction_signature = ${record.signature},
          updated_at = ${new Date().toISOString()}
      WHERE idempotency_key = ${record.idempotencyKey}
    `;
    if (result.count === 0) throw new Error("faucet claim not found");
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

    reserve,

    /**
     * ClaimStore compatibility adapter. It delegates to the same locked
     * reservation path, so a caller can never bypass policy with a direct
     * insert. Status and signature are ignored on insert: claims can only
     * become confirmed through `update` after reconciliation.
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
