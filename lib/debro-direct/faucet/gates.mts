import { FAUCET_DISTRIBUTOR_ADDRESS } from "./amounts.mts";
import { DEFAULT_CLAIM_POLICY, type ClaimPolicy } from "./policy.mts";
import type { FaucetUnavailableReason } from "./status.mts";

export interface FaucetServerConfig {
  readonly distributor: string;
  readonly policy: ClaimPolicy;
}

export type FaucetConfigResult =
  | { readonly ok: true; readonly config: FaucetServerConfig }
  | { readonly ok: false; readonly reason: FaucetUnavailableReason };

/** Deployment approval and signer provisioning are independent gates. */
export function evaluateFaucetEnv(
  env: Record<string, string | undefined>,
  signerAvailable = false,
): FaucetConfigResult {
  if (env.DEBRO_DIRECT_FAUCET_ENABLED !== "1") return { ok: false, reason: "disabled" };
  if (env.DEBRO_DIRECT_FAUCET_OWNER_APPROVED !== "owner-approved-h3d-devnet") {
    return { ok: false, reason: "owner-approval-missing" };
  }
  const distributor = env.DEBRO_DIRECT_FAUCET_DISTRIBUTOR_ADDRESS;
  if (distributor !== FAUCET_DISTRIBUTOR_ADDRESS || env.VERCEL_ENV !== "preview" ||
      env.VERCEL_GIT_COMMIT_REF !== "dev3") {
    return { ok: false, reason: "configuration-invalid" };
  }
  if (!signerAvailable) return { ok: false, reason: "distribution-not-activated" };
  return { ok: true, config: { distributor, policy: DEFAULT_CLAIM_POLICY } };
}

export const FAUCET_ENV_NAMES = [
  "DEBRO_DIRECT_FAUCET_ENABLED",
  "DEBRO_DIRECT_FAUCET_OWNER_APPROVED",
  "DEBRO_DIRECT_FAUCET_DISTRIBUTOR_ADDRESS",
  "DEBRO_DIRECT_FAUCET_DISTRIBUTOR_KEY",
  "DEBRO_DIRECT_FAUCET_COOLDOWN_MS",
] as const;
