import "server-only";
import { getCanaryRuntime } from "./canary-runtime";
import { readDevelopmentTransactionProfile, type DevelopmentTransactionApproval } from "./development-transaction-profile.mts";

type Capability = "intake" | "recovery";
export type MainnetTradingRuntime = Pick<NonNullable<Awaited<ReturnType<typeof getCanaryRuntime>>>,
  "reader" | "investmentBalances" | "investment" | "managedTrading" | "resolveWallets" | "storage" | "quoteTransport" | "rpc">;

function getDevelopmentApproval(): DevelopmentTransactionApproval | null {
  // #338 is pending. Environment switches and deployment attestation alone cannot authorize trading or recovery.
  return null;
}

export function developmentTradingMode() {
  return readDevelopmentTransactionProfile(process.env, getDevelopmentApproval())?.mode ?? null;
}

export function getMainnetTradingRuntime(_capability: Capability): Promise<MainnetTradingRuntime> | null {
  // #341 binds the existing Swap services. Development cannot fall through to the canary runtime.
  if (process.env.VERCEL_GIT_COMMIT_REF === "development") return null;
  return getCanaryRuntime();
}
