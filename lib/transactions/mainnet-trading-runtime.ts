import "server-only";
import { openDevelopmentMainnetRuntime } from "./development-transaction-runtime";
import { getCanaryRuntime } from "./canary-runtime";
import { readDevelopmentTransactionProfile, type DevelopmentTransactionApproval } from "./development-transaction-profile.mts";

type Capability = "intake" | "recovery";
export type MainnetTradingRuntime = Pick<NonNullable<Awaited<ReturnType<typeof getCanaryRuntime>>>,
  "reader" | "investmentBalances" | "investment" | "managedTrading" | "resolveWallets" | "storage" | "quoteTransport" | "rpc" | "portfolio">;

function getDevelopmentApproval(): DevelopmentTransactionApproval | null {
  // #338 is pending. Environment switches and deployment attestation alone cannot authorize trading or recovery.
  return null;
}

const getDevelopmentProfile = () => readDevelopmentTransactionProfile(process.env, getDevelopmentApproval());

export function developmentTradingMode() {
  return getDevelopmentProfile()?.mode ?? null;
}

type DevelopmentProfile = NonNullable<ReturnType<typeof getDevelopmentProfile>>;
let recovery: Promise<MainnetTradingRuntime> | undefined;

function loadDevelopmentTradingRuntime(profile: DevelopmentProfile): Promise<MainnetTradingRuntime> | null {
  if (profile.mode === "intake") return null; // #341 supplies the approved provider binding.
  return recovery ??= openDevelopmentMainnetRuntime(profile, null).catch(() => {
    recovery = undefined;
    throw new Error("development-runtime-unavailable");
  });
}

export function getMainnetTradingRuntime(capability: Capability): Promise<MainnetTradingRuntime> | null {
  // #341 binds the existing Swap services. Development cannot fall through to the canary runtime.
  if (process.env.VERCEL_GIT_COMMIT_REF === "development") {
    const profile = getDevelopmentProfile();
    if (!profile || (capability === "intake" && profile.mode !== "intake")) return null;
    return loadDevelopmentTradingRuntime(profile);
  }
  return getCanaryRuntime();
}
