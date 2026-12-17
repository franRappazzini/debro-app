import "server-only";
import { openDevelopmentMainnetRuntime } from "./development-transaction-runtime";
import { getDevelopmentJupiterAccess } from "./development-jupiter";
import { createJupiterDiagnosticOrderGet, createJupiterQuoteTransport } from "./jupiter-quote-transport.mts";
import { createManagedJupiterExecute } from "./jupiter-adapter.mts";
import { getCanaryRuntime } from "./canary-runtime";
import { readDevelopmentTransactionProfile, type DevelopmentTransactionApproval } from "./development-transaction-profile.mts";

type Capability = "intake" | "recovery";
export type MainnetTradingRuntime = Pick<NonNullable<Awaited<ReturnType<typeof getCanaryRuntime>>>,
  "reader" | "investmentBalances" | "investment" | "managedTrading" | "resolveWallets" | "storage" | "quoteTransport" | "rpc" | "portfolio"> & { approvalExpiresAt?: number };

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
let intake: Promise<MainnetTradingRuntime> | undefined;

function loadDevelopmentRecovery(profile: DevelopmentProfile): Promise<MainnetTradingRuntime> {
  return recovery ??= openDevelopmentMainnetRuntime({ ...profile, mode: "recovery" }, null).catch(() => {
    recovery = undefined;
    throw new Error("development-runtime-unavailable");
  });
}

async function loadDevelopmentTradingRuntime(profile: DevelopmentProfile, capability: Capability): Promise<MainnetTradingRuntime | null> {
  if (profile.mode === "recovery") return loadDevelopmentRecovery(profile);
  const access = await getDevelopmentJupiterAccess("trading").catch(() => null);
  if (!access || !access.allowsDispatch()) return capability === "recovery" ? loadDevelopmentRecovery(profile) : null;
  return intake ??= openDevelopmentMainnetRuntime(profile, {
    orderGet: wallet => createJupiterDiagnosticOrderGet(wallet, { development: access }),
    quoteTransport: createJupiterQuoteTransport({ development: access }),
    // Execute uses its independently approved bucket, outside main GET accounting.
    execute: createManagedJupiterExecute(access.apiKey),
    allowsDispatch: access.allowsDispatch,
  }).catch(() => {
    intake = undefined;
    throw new Error("development-runtime-unavailable");
  });
}

export function getMainnetTradingRuntime(capability: Capability): Promise<MainnetTradingRuntime | null> | null {
  // #341 binds the existing Swap services. Development cannot fall through to the canary runtime.
  if (process.env.VERCEL_GIT_COMMIT_REF === "development") {
    const profile = getDevelopmentProfile();
    if (!profile || (capability === "intake" && profile.mode !== "intake")) return null;
    return loadDevelopmentTradingRuntime(profile, capability);
  }
  return getCanaryRuntime();
}
