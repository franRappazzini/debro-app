import "server-only";

import { getFaucetSql } from "./database.mts";
import {
  createPostgresClaimStore,
  type DurableClaimStore,
} from "./durable-store-core.mts";

let cached: DurableClaimStore | null = null;

/**
 * Server-only durable store entry point. It is intentionally NOT wired into
 * the public claim route in this milestone: distribution stays disabled and a
 * separate, explicitly authorized change must connect it to the pipeline.
 */
export function getFaucetClaimStore(): DurableClaimStore {
  if (cached === null) cached = createPostgresClaimStore(getFaucetSql());
  return cached;
}
