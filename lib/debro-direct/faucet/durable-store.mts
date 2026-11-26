import "server-only";

import { getFaucetSql } from "./database.mts";
import {
  createPostgresClaimStore,
  type DurableClaimStore,
} from "./durable-store-core.mts";

let cached: DurableClaimStore | null = null;

/** Server-only store with one shared PostgreSQL connection pool. */
export function getFaucetClaimStore(): DurableClaimStore {
  if (cached === null) cached = createPostgresClaimStore(getFaucetSql());
  return cached;
}
