import { readDevelopmentMainnetConfiguration } from "../portfolio/development-mainnet.mts";
import { developmentHandoverSlot, type DevelopmentWalletHandover } from "./development-wallet-handover.mts";

type Environment = Parameters<typeof readDevelopmentMainnetConfiguration>[0];

/** Only a separately reviewed server policy can supply this binding. */
export type DevelopmentTransactionApproval = {
  readonly projectId: string;
  readonly deploymentId: string;
  readonly commit: string;
  readonly appId: string;
  readonly clientId: string;
  readonly rpcFingerprint: string;
  readonly expiresAt: number;
  readonly mode: "intake" | "recovery";
  readonly handover?: DevelopmentWalletHandover;
};

export function readDevelopmentTransactionProfile(
  env: Environment, approval: DevelopmentTransactionApproval | null, now = Date.now(),
) {
  if (!approval || !Number.isSafeInteger(approval.expiresAt) || !Number.isSafeInteger(now) || now >= approval.expiresAt ||
      !/^prj_[A-Za-z0-9]+$/u.test(approval.projectId) || approval.projectId !== env.VERCEL_PROJECT_ID ||
      !/^dpl_[A-Za-z0-9]+$/u.test(approval.deploymentId) || approval.deploymentId !== env.VERCEL_DEPLOYMENT_ID ||
      !/^[0-9a-f]{40}$/u.test(approval.commit) || approval.commit !== env.VERCEL_GIT_COMMIT_SHA ||
      env.VERCEL_TARGET_ENV !== "preview" ||
      Object.keys(env).some(name => name.startsWith("DEBRO_CANARY_") && Boolean(env[name]))) return null;
  const configuration = readDevelopmentMainnetConfiguration(env);
  if (configuration.status !== "ready" || configuration.appId !== approval.appId ||
      configuration.clientId !== approval.clientId || approval.rpcFingerprint !== env.DEBRO_DEVELOPMENT_RPC_URL_SHA256) return null;
  if (approval.mode === "recovery") {
    const trading = env.DEBRO_DEVELOPMENT_TRADING_ENABLED;
    return trading === "false" ? { configuration, mode: "recovery", expiresAt: approval.expiresAt } as const : null;
  }
  if (approval.mode !== "intake" || env.DEBRO_DEVELOPMENT_TRADING_ENABLED !== "true" || !approval.handover) return null;
  const floor = developmentHandoverSlot(approval.handover);
  return floor === null ? null : { configuration, mode: "intake", floor, expiresAt: approval.expiresAt } as const;
}
