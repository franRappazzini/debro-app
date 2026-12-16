/** Offline intent primitives. These do not authorize a signature or submission. */
export type IntentStatus = "prepared" | "signing" | "pending" | "finalized" | "failed" | "expired";

export const canaryWalletSigningTimeoutMs = 45_000;
export const canarySigningSubmissionGraceMs = 15_000;
// This margin covers server preflight and the durable single-dispatch claim, not chain lifetime.
export const canaryApprovedOperationLifetimeMs = canaryWalletSigningTimeoutMs + canarySigningSubmissionGraceMs;

export interface TransactionIntent {
  readonly id: string;
  readonly userId: string;
  readonly wallet: string;
  readonly network: "mainnet";
  readonly operation: "swap";
  readonly inputMint: string;
  readonly outputMint: string;
  readonly inputAtoms: string;
  readonly quotedOutputAtoms: string;
  readonly minimumOutputAtoms: string;
  readonly slippageBps: number;
  readonly maxPriceImpactBps: number;
  readonly fees: readonly { readonly mint: string; readonly maximumAtoms: string }[];
  readonly providerRequestId: string;
  readonly messageCommitment: string;
  readonly blockhash: string;
  readonly lastValidBlockHeight: string | null;
  readonly expiresAt: number;
  readonly status: IntentStatus;
  readonly createdAt: number;
  readonly updatedAt: number;
}

const transitions: Readonly<Record<IntentStatus, readonly IntentStatus[]>> = {
  prepared: ["signing", "expired"],
  signing: ["pending", "failed", "expired"],
  pending: ["finalized", "failed"],
  finalized: [], failed: [], expired: [],
};

export function transitionIntent(intent: TransactionIntent, userId: string, wallet: string,
  next: IntentStatus, now: number, commitment: string): TransactionIntent {
  if (!userId || intent.userId !== userId || !wallet || intent.wallet !== wallet) throw new Error("intent-owner-mismatch");
  if (commitment !== intent.messageCommitment) throw new Error("intent-message-mismatch");
  if (!Number.isSafeInteger(now) || now < intent.updatedAt) throw new Error("invalid-time");
  if (!transitions[intent.status].includes(next)) throw new Error("invalid-intent-transition");
  if (intent.status !== "pending" && now >= intent.expiresAt && next !== "expired") throw new Error("intent-expired");
  if (next === "expired" && now < intent.expiresAt) throw new Error("intent-not-expired");
  return { ...intent, status: next, updatedAt: now };
}
