import "server-only";

import {
  createFaucetSql,
  FAUCET_DATABASE_URL_ENV,
  resolveFaucetDatabaseUrl,
  type FaucetSql,
} from "./database-config.mts";

export { FAUCET_DATABASE_URL_ENV };

let cached: FaucetSql | null = null;

/**
 * The only production reader of DEBRO_DIRECT_FAUCET_DATABASE_URL.
 * Missing or invalid configuration throws before any connection is opened.
 */
export function getFaucetSql(): FaucetSql {
  if (cached === null) {
    cached = createFaucetSql(resolveFaucetDatabaseUrl(process.env));
  }
  return cached;
}
