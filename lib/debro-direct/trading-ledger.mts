import { randomUUID } from "node:crypto";
import type { JSONValue, Sql } from "postgres";
import type { PreparedTrade } from "./trading-chain.mts";
import type { DirectIntent, Side, TradeResult, TradeStatus } from "./trading-intent.mts";

export type TradeOwner = { userId: string; wallet: string };

export type TradeRow = {
  id: string; status: TradeStatus; preparation: PreparedTrade; signature: string | null;
  closes_order: boolean | null; refund_atoms: string | null;
  created_at?: string | Date;
};

export type TradeHistoryEntry = {
  readonly id: string;
  readonly status: TradeStatus;
  readonly createdAt: string;
  readonly signature: string | null;
  readonly operation: DirectIntent["operation"];
  readonly side: Side | null;
  readonly outcome: "pending" | "placed" | "executed" | "partial" | "canceled" | "ready" | "failed";
};

export function historyEntry(row: TradeRow): TradeHistoryEntry {
  const intent = row.preparation.review.intent;
  const side = "side" in intent ? intent.side : null;
  let outcome: TradeHistoryEntry["outcome"] = "pending";
  if (row.status === "failed") outcome = "failed";
  else if (row.status === "finalized") {
    if (intent.operation === "create") outcome = "placed";
    else if (intent.operation === "fill") outcome = row.closes_order ? "executed" : "partial";
    else if (intent.operation === "cancel") outcome = "canceled";
    else outcome = "ready";
  }
  return {
    id: row.id, status: row.status, createdAt: String(row.created_at ?? ""), signature: row.signature,
    operation: intent.operation, side, outcome,
  };
}

export function publicTrade(row: TradeRow): TradeResult {
  return {
    id: row.id, status: row.status, review: row.preparation.review, signature: row.signature,
    closesOrder: row.closes_order ?? undefined, refundAtoms: row.refund_atoms ?? undefined,
    followUp: row.preparation.followUp ?? null,
    setupId: row.preparation.setupId,
  };
}

export function tradingLedger(sql: Sql) {
  async function current({ userId, wallet }: TradeOwner, id: string | null) {
    await sql`
      UPDATE debro_direct.trades SET status = 'failed'
      WHERE user_id = ${userId} AND wallet = ${wallet}
        AND status IN ('prepared', 'signing') AND expires_at <= statement_timestamp()
    `;
    const rows = await sql<TradeRow[]>`
      SELECT id, status, preparation, signature, closes_order, refund_atoms
      FROM debro_direct.trades WHERE user_id = ${userId} AND wallet = ${wallet}
        AND (${id}::uuid IS NULL OR id = ${id}::uuid)
      ORDER BY (status IN ('prepared', 'signing', 'pending')) DESC, created_at DESC LIMIT 1
    `;
    return rows[0] ?? null;
  }

  async function reserveReview({ userId, wallet }: TradeOwner, preparation: PreparedTrade) {
    return sql.begin(async tx => {
      // One reservation decision at a time covers both per-user and per-wallet limits.
      await tx`SELECT pg_advisory_xact_lock(647338620178131589::bigint)`;
      await tx`
        UPDATE debro_direct.trades SET status = 'failed'
        WHERE wallet = ${wallet} AND status IN ('prepared', 'signing') AND expires_at <= statement_timestamp()
      `;
      const [blocked] = await tx`
        SELECT 1 FROM debro_direct.trades WHERE wallet = ${wallet} AND status IN ('prepared', 'signing', 'pending')
      `;
      if (blocked) throw new Error("trade-in-progress");
      if (preparation.setupId) {
        const [consumed] = await tx`
          SELECT 1 FROM debro_direct.trades
          WHERE user_id = ${userId} AND wallet = ${wallet} AND signature IS NOT NULL
            AND preparation->>'setupId' = ${preparation.setupId}
        `;
        if (consumed) throw new Error("review-unavailable");
      }
      const [limits] = await tx<{ user_count: number; wallet_count: number }[]>`
        SELECT count(*) FILTER (WHERE user_id = ${userId})::int AS user_count,
               count(*) FILTER (WHERE wallet = ${wallet})::int AS wallet_count
        FROM debro_direct.trades WHERE created_at >= statement_timestamp() - interval '24 hours'
          AND (user_id = ${userId} OR wallet = ${wallet})
      `;
      if (limits.user_count >= 30 || limits.wallet_count >= 30) throw new Error("daily-limit");
      const [row] = await tx<TradeRow[]>`
        INSERT INTO debro_direct.trades (id, user_id, wallet, status, preparation)
        VALUES (${randomUUID()}, ${userId}, ${wallet}, 'prepared', ${tx.json(preparation as unknown as JSONValue)})
        RETURNING id, status, preparation, signature, closes_order, refund_atoms
      `;
      return row;
    });
  }

  // The sole state transition which grants the browser permission to open the wallet prompt.
  async function beginSigning({ userId, wallet }: TradeOwner, id: string) {
    const [row] = await sql<TradeRow[]>`
      UPDATE debro_direct.trades SET status = 'signing'
      WHERE id = ${id} AND user_id = ${userId} AND wallet = ${wallet}
        AND status = 'prepared' AND expires_at > statement_timestamp()
      RETURNING id, status, preparation, signature, closes_order, refund_atoms
    `;
    return row ?? null;
  }

  // Commit the exact signature durably before sending. A retry can only reconcile.
  async function beginSubmission({ userId, wallet }: TradeOwner, id: string, signature: string) {
    const [row] = await sql<TradeRow[]>`
      UPDATE debro_direct.trades SET status = 'pending', signature = ${signature}
      WHERE id = ${id} AND user_id = ${userId} AND wallet = ${wallet}
        AND status = 'signing' AND expires_at > statement_timestamp()
      RETURNING id, status, preparation, signature, closes_order, refund_atoms
    `;
    return row ?? null;
  }

  async function discard({ userId, wallet }: TradeOwner, id: string) {
    const [row] = await sql<TradeRow[]>`
      UPDATE debro_direct.trades SET status = 'failed'
      WHERE id = ${id} AND user_id = ${userId} AND wallet = ${wallet} AND status IN ('prepared', 'signing')
      RETURNING id, status, preparation, signature, closes_order, refund_atoms
    `;
    return row ?? null;
  }

  async function settle({ userId, wallet }: TradeOwner, id: string, signature: string, result: {
    status: "failed" | "finalized"; closesOrder?: boolean; refundAtoms?: string; finalizedSlot?: string;
  }) {
    const finality = result.finalizedSlot === undefined ? {} : { finalizedSlot: result.finalizedSlot };
    const [row] = await sql<TradeRow[]>`
      UPDATE debro_direct.trades SET status = ${result.status},
        closes_order = ${result.closesOrder ?? null}, refund_atoms = ${result.refundAtoms ?? null},
        preparation = preparation || ${sql.json(finality)}::jsonb
      WHERE id = ${id} AND user_id = ${userId} AND wallet = ${wallet}
        AND status = 'pending' AND signature = ${signature}
      RETURNING id, status, preparation, signature, closes_order, refund_atoms
    `;
    return row ?? null;
  }

  // Wallet-scoped, read-only journal. Never returns rows owned by another user.
  async function history({ userId, wallet }: TradeOwner): Promise<TradeHistoryEntry[]> {
    const rows = await sql<TradeRow[]>`
      SELECT id, status, preparation, signature, closes_order, refund_atoms, created_at
      FROM debro_direct.trades WHERE user_id = ${userId} AND wallet = ${wallet}
      ORDER BY created_at DESC LIMIT 12
    `;
    return rows.map(historyEntry);
  }

  return { current, reserveReview, beginSigning, beginSubmission, discard, settle, history };
}
