/**
 * Offline, read-only export of the exact Owner-reviewed Dev3 faucet policy.
 * No Privy API, credentials, wallet mutation, signing or broadcasting.
 *
 * Run from the repository root with Node 26 after `npm ci`:
 *   node scripts/export-dev3-faucet-privy-policy.mjs
 */
import {
  buildExpectedPrivyFaucetPolicy,
} from "../lib/debro-direct/faucet/privy-policy.mts";
import {
  FAUCET_DISTRIBUTOR_ADDRESS,
  LEGACY_DISTRIBUTOR_ADDRESS,
  OWNER_APPROVED_PRIVY_DISTRIBUTOR_ADDRESS,
} from "../lib/debro-direct/faucet/amounts.mts";

const APPROVED_ADDRESS = "Cf5pS7DwXu3y5nzZP6LcmuVZA8uUd1Pvi61Fan9oMvwv";
const OWNER_QUORUM_ID = "n606kib2fyf8wjjk17zkfq0s";

if (
  FAUCET_DISTRIBUTOR_ADDRESS !== APPROVED_ADDRESS ||
  OWNER_APPROVED_PRIVY_DISTRIBUTOR_ADDRESS !== APPROVED_ADDRESS ||
  LEGACY_DISTRIBUTOR_ADDRESS === APPROVED_ADDRESS
) {
  throw new Error("Dev3 Privy faucet distributor pin does not match Owner approval");
}

const policy = await buildExpectedPrivyFaucetPolicy();
// This is a review/provisioning document, not an SDK call or installed resource.
// Server-assigned policy/rule IDs are intentionally absent until Privy creates them.
process.stdout.write(`${JSON.stringify({ ...policy, owner_id: OWNER_QUORUM_ID }, null, 2)}\n`);
