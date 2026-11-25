import { isAllowedDistributor } from "./amounts.mts";
import type { ClaimPolicy } from "./policy.mts";
import type { FaucetUnavailableReason } from "./status.mts";

export interface FaucetServerConfig {
  readonly distributor: string;
  readonly policy: ClaimPolicy;
}

export type FaucetConfigResult =
  | { readonly ok: true; readonly config: FaucetServerConfig }
  | { readonly ok: false; readonly reason: FaucetUnavailableReason };

/**
 * Pure activation gates. The private key name is documented for the Owner but
 * is deliberately never read: this milestone has no key-handling or payout path.
 */
export function evaluateFaucetEnv(env: Record<string, string | undefined>): FaucetConfigResult {
  if (env.DEBRO_DIRECT_FAUCET_ENABLED !== "1") return { ok: false, reason: "disabled" };
  if (env.DEBRO_DIRECT_FAUCET_OWNER_APPROVED !== "owner-approved-h3d-devnet") {
    return { ok: false, reason: "owner-approval-missing" };
  }
  const distributor = env.DEBRO_DIRECT_FAUCET_DISTRIBUTOR_ADDRESS;
  if (!isAllowedDistributor(distributor)) return { ok: false, reason: "configuration-invalid" };
  // No durable claim store exists in this milestone. Never fall back to memory.
  return { ok: false, reason: "claim-store-unavailable" };
}

export const FAUCET_ENV_NAMES = [
  "DEBRO_DIRECT_FAUCET_ENABLED",
  "DEBRO_DIRECT_FAUCET_OWNER_APPROVED",
  "DEBRO_DIRECT_FAUCET_DISTRIBUTOR_ADDRESS",
  "DEBRO_DIRECT_FAUCET_DISTRIBUTOR_KEY",
  "DEBRO_DIRECT_FAUCET_COOLDOWN_MS",
] as const;
