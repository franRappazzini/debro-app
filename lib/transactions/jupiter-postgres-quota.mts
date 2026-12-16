import type postgres from "postgres";
import { createJupiterCoordinator, initialJupiterQuota, type JupiterQuotaState, type JupiterQuotaStore } from "./jupiter-request-coordinator.mts";

export function postgresJupiterQuota(sql: postgres.Sql, scope: string): JupiterQuotaStore {
  return change => sql.begin(async transaction => {
    await transaction`SELECT set_config('lock_timeout', '500ms', true), set_config('statement_timeout', '1500ms', true)`;
    // The volatile timestamp is sampled after the locked row is available.
    const locked = () => transaction<{ state: JupiterQuotaState; now: number }[]>`WITH locked AS MATERIALIZED (
        SELECT state FROM debro_transactions.jupiter_main_quota WHERE scope = ${scope} FOR UPDATE
      )
      SELECT state, floor(extract(epoch from clock_timestamp()) * 1000)::float8 AS now FROM locked`;
    let [row] = await locked();
    if (!row) {
      await transaction`INSERT INTO debro_transactions.jupiter_main_quota (scope, state)
        VALUES (${scope}, ${transaction.json(initialJupiterQuota())}) ON CONFLICT DO NOTHING`;
      [row] = await locked();
    }
    const result = change(row.state, row.now);
    await transaction`UPDATE debro_transactions.jupiter_main_quota SET state = ${transaction.json(row.state)} WHERE scope = ${scope}`;
    return { result };
  }).then(({ result }) => result);
}

/** Development-local pacing. Live composition requires a separately approved allocation. */
export function developmentJupiterCoordinator(sql: postgres.Sql) {
  return createJupiterCoordinator(postgresJupiterQuota(sql, "development:main"), 30, 2_000);
}
