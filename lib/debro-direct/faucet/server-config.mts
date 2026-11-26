import "server-only";

import { evaluateFaucetEnv, type FaucetConfigResult } from "./gates.mts";
import type { FaucetPayoutSigner } from "./payout-transaction.mts";

/** Server-only entry point: environment access stays behind `server-only`. */
export function readFaucetConfig(signer = getFaucetPayoutSigner()): FaucetConfigResult {
  return evaluateFaucetEnv(process.env, signer !== null);
}

/** Provisioning is an Owner decision. The deployment has no signer provider
 * until a reviewed provider implementation is explicitly approved. */
export function getFaucetPayoutSigner(): FaucetPayoutSigner | null {
  return null;
}
