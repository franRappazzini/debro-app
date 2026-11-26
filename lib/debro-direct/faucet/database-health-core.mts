/**
 * Read-only faucet database health probe.
 *
 * This is the pure core: the caller supplies an already-configured client, so
 * this file never reads the environment and never constructs a PostgreSQL
 * client. The `server-only` wrapper (`database-health.mts`) supplies
 * `getFaucetSql()`. Keeping the query here lets Node tests exercise it against
 * the disposable PostgreSQL test database.
 *
 * The query verifies the baseline schema and the singleton lock. Activation
 * also needs the claim/journal permissions that the runtime uses.
 * Claim rows are never selected and no write or DDL
 * statement is ever issued. Errors are collapsed to `unavailable` so no SQL
 * message, host, username or connection detail can escape.
 */

import type { FaucetSql } from "./database-config.mts";

export type FaucetStorageStatus = "ready" | "unavailable";

interface HealthRow {
  ready: boolean;
}

export async function checkFaucetStorage(
  connect: () => FaucetSql, requirePayoutJournal = false,
): Promise<FaucetStorageStatus> {
  try {
    const sql = connect();
    const rows = await sql<HealthRow[]>`
      SELECT (
        to_regclass('debro_direct.faucet_claims') IS NOT NULL
        AND to_regclass('debro_direct.faucet_claim_lock') IS NOT NULL
        AND (NOT ${requirePayoutJournal}::boolean
          OR (
            to_regclass('debro_direct.faucet_payout_attempts') IS NOT NULL
            AND has_schema_privilege(to_regnamespace('debro_direct'), 'USAGE')
            AND has_table_privilege(to_regclass('debro_direct.faucet_claim_lock'), 'UPDATE')
            AND NOT EXISTS (
              SELECT 1
              FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE']) AS required(privilege)
              WHERE has_table_privilege(to_regclass('debro_direct.faucet_claims'), privilege) IS DISTINCT FROM TRUE
                 OR has_table_privilege(to_regclass('debro_direct.faucet_payout_attempts'), privilege) IS DISTINCT FROM TRUE
            )
          ))
        AND (
          SELECT count(*) = 1 AND bool_and(id = 1)
          FROM debro_direct.faucet_claim_lock
        )
      ) AS ready
    `;
    return rows.length === 1 && rows[0]!.ready === true ? "ready" : "unavailable";
  } catch {
    // Deliberately swallow the error: callers receive only the coarse status.
    return "unavailable";
  }
}
