import "server-only";

import { evaluateFaucetEnv, type FaucetConfigResult } from "./gates.mts";
import { getDevnetKeypairSigner } from "./devnet-keypair-signer.mts";
import type { FaucetPayoutSigner } from "./payout-transaction.mts";

/** Server-only entry point: environment access stays behind `server-only`. */
export function readFaucetConfig(signer = getFaucetPayoutSigner()): FaucetConfigResult {
  return evaluateFaucetEnv(process.env, signer !== null);
}

/**
 * Dev3 is an isolated, fictional-token Devnet demo: the signer is a single
 * server-managed keypair, restricted to Vercel Preview on `dev3`. It is created
 * only when the keypair decodes to the pinned distributor address. This is not
 * activation: `DEBRO_DIRECT_FAUCET_ENABLED`, Owner approval and the database
 * gates are still required before any claim can be reserved or sent.
 */
export function getFaucetPayoutSigner(): FaucetPayoutSigner | null {
  return getDevnetKeypairSigner(process.env);
}
