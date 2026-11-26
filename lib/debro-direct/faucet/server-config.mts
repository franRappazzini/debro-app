import "server-only";

import { PrivyClient } from "@privy-io/node";
import { evaluateFaucetEnv, type FaucetConfigResult } from "./gates.mts";
import { isAllowedDistributor } from "./amounts.mts";
import type { FaucetPayoutSigner } from "./payout-transaction.mts";
import { createPrivyFaucetPayoutSigner } from "./privy-signer.mts";
import { readPrivySignerConfig } from "./privy-signer-config.mts";

/** Server-only entry point: environment access stays behind `server-only`. */
export function readFaucetConfig(signer = getFaucetPayoutSigner()): FaucetConfigResult {
  return evaluateFaucetEnv(process.env, signer !== null);
}

/**
 * Provisioning is an Owner decision. A wallet identifier alone is never proof
 * that ownership, authorization or a restrictive policy exists. The adapter is
 * constructed only when every static server condition is satisfied and the new
 * distributor public address has been pinned by the Human Owner in reviewed
 * source. Live wallet/policy state is re-verified on every signing call.
 */
export function getFaucetPayoutSigner(): FaucetPayoutSigner | null {
  const result = readPrivySignerConfig(process.env);
  if (!result.ok) return null;
  const { config } = result;
  if (!isAllowedDistributor(config.expectedDistributor)) return null;
  const client = new PrivyClient({ appId: config.appId, appSecret: config.appSecret });
  return createPrivyFaucetPayoutSigner(config, client);
}
