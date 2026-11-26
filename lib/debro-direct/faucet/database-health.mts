import "server-only";

import { getFaucetSql } from "./database.mts";
import {
  checkFaucetStorage,
  type FaucetStorageStatus,
} from "./database-health-core.mts";

export type { FaucetStorageStatus };

/**
 * Server-only health check. Uses the single configured faucet client and its
 * existing connection timeout; returns only `ready` or `unavailable`.
 */
export async function checkFaucetDatabaseHealth(requirePayoutJournal = false): Promise<FaucetStorageStatus> {
  return checkFaucetStorage(getFaucetSql, requirePayoutJournal);
}
