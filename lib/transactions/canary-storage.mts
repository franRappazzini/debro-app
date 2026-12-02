import { randomUUID } from "node:crypto";
import type { Sql } from "postgres";
import { walletNetworks } from "../portfolio/networks.mts";
import { integer } from "./amounts.mts";
import { type RecoveryProgress, type RecoveryTarget, initialRecoveryProgress } from "./jupiter-recovery.mts";
import type { CanaryOrder } from "./mainnet-canary.mts";
import { digest } from "./reconciliation.mts";

const environment = "gecko-mainnet";
type JSONValue = Parameters<Sql["json"]>[0];

/** The operator enrolls a dedicated database once. No implicit connection or enrollment. */
export async function openCanaryStorage(sql: Sql, privyAppId: string, now = Date.now) {
  const [enrolled] = await sql`
    SELECT id FROM debro_transactions.canary_environment
    WHERE id = ${environment} AND genesis = ${walletNetworks.mainnet.genesis} AND privy_app_id = ${privyAppId}
  `;
  if (!enrolled) throw new Error("unverified-canary-database");
  type Owner = Pick<CanaryOrder["evidence"], "userId" | "sessionId" | "wallet">;
  type StoredReview = {
    id: string; wallet: string; commitment: string; expires_at_ms: string;
    payload: { terms: { direction: "buy" | "sell"; assetId: string; inputAtoms: string; outputAtoms: string; minimumOutputAtoms: string;
      expiresAt: number; display: CanaryOrder["display"]; eligibleForExecution: false }; providerRequestId: string; transaction: string };
  };
  const present = (row: StoredReview | undefined) => {
    if (!row || now() >= Number(row.expires_at_ms)) throw new Error("unavailable-canary-review");
    return { operationId: row.id, commitment: row.commitment, terms: row.payload.terms };
  };
  return {
    async heldAtoms(scope: { environment: "gecko-mainnet"; network: "mainnet"; account: string; observedAt: number }) {
      if (scope.environment !== environment || scope.network !== "mainnet") throw new Error("wrong-reservation-environment");
      const [{ held }] = await sql<{ held: string }[]>`
        SELECT coalesce(sum(spend_atoms), 0)::text AS held FROM debro_transactions.intents
        WHERE network = 'mainnet' AND spend_account = ${scope.account}
          AND (reservation = 'held' OR (status = 'finalized' AND updated_at_ms >= ${scope.observedAt}))
      `;
      return held;
    },
    async saveReview(order: CanaryOrder, idempotencyKey: string) {
      const { evidence, expiresAt, policy, inspection } = order;
      if (evidence.environment !== environment || evidence.network !== "mainnet" ||
          now() >= expiresAt || expiresAt > evidence.expiresAt || !/^[A-Za-z0-9_-]{1,128}$/u.test(idempotencyKey)) {
        throw new Error("invalid-canary-review");
      }
      const terms = { direction: order.direction, assetId: order.assetId, inputAtoms: order.inputAtoms,
        outputAtoms: order.outputAtoms, minimumOutputAtoms: order.minimumOutputAtoms, expiresAt, display: order.display, eligibleForExecution: false };
      const payload = { terms, environment, network: evidence.network, userId: evidence.userId, sessionId: evidence.sessionId,
        wallet: evidence.wallet, policy, balanceSlot: evidence.slot, balanceObservedAt: evidence.observedAt,
        orderCosts: order.orderCosts, slippageBps: order.slippageBps, priceImpactPercent: order.priceImpactPercent,
        providerRequestId: order.providerRequestId, transaction: order.transaction, inspection };
      const commitment = digest(payload);
      const row = await sql.begin(async tx => {
        await tx`
          INSERT INTO debro_transactions.canary_reviews (id, environment, user_id, session_id, wallet, idempotency_key, expires_at_ms, commitment, payload)
          VALUES (${randomUUID()}, ${environment}, ${evidence.userId}, ${evidence.sessionId}, ${evidence.wallet}, ${idempotencyKey},
            ${expiresAt}, ${commitment}, ${tx.json(payload as JSONValue)})
          ON CONFLICT (environment, user_id, session_id, wallet, idempotency_key) DO NOTHING
        `;
        const [stored] = await tx<StoredReview[]>`
          SELECT id, wallet, expires_at_ms, commitment, payload FROM debro_transactions.canary_reviews
          WHERE environment = ${environment} AND user_id = ${evidence.userId} AND session_id = ${evidence.sessionId}
            AND wallet = ${evidence.wallet} AND idempotency_key = ${idempotencyKey}
        `;
        if (!stored || stored.commitment !== commitment) throw new Error("canary-review-idempotency-conflict");
        return stored;
      });
      return present(row);
    },
    async getReviewByRequest(owner: Owner, idempotencyKey: string) {
      const [row] = await sql<StoredReview[]>`
        SELECT id, wallet, expires_at_ms, commitment, payload FROM debro_transactions.canary_reviews
        WHERE environment = ${environment} AND user_id = ${owner.userId} AND session_id = ${owner.sessionId}
          AND wallet = ${owner.wallet} AND idempotency_key = ${idempotencyKey}
      `;
      return row ? present(row) : null;
    },
    async getReview(owner: Owner, operationId: string) {
      const [row] = await sql<StoredReview[]>`
        SELECT id, wallet, expires_at_ms, commitment, payload FROM debro_transactions.canary_reviews
        WHERE id = ${operationId} AND environment = ${environment} AND user_id = ${owner.userId}
          AND session_id = ${owner.sessionId} AND wallet = ${owner.wallet}
      `;
      return present(row);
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
        RETURNING revision
      `;
      return Boolean(row);
    },
  };
}
