/** Wallet-scoped, read-only rules for the DeBro Demo getting-started card. */

import type { TradeHistoryEntry } from "./trading-ledger.mts";
import type { TradeResult } from "./trading-intent.mts";
import type { DirectSnapshotDTO } from "./types.mts";

export type DemoOnboardingState = "hidden" | "funded" | "unfunded";

export function onboardingDismissalKey(wallet: string): string {
  return `debro:demo-onboarding:dismissed:${wallet}`;
}

function positive(value: string | null | undefined): boolean {
  if (!value) return false;
  try { return BigInt(value) > BigInt(0); } catch { return false; }
}

/** Only an authoritative wallet snapshot with SOL and a demo token completes step 1. */
export function demoFundsReady(snapshot: DirectSnapshotDTO | null | undefined): boolean {
  if (!snapshot || snapshot.error || !snapshot.tokens?.length || !positive(snapshot.lamports)) return false;
  return snapshot.tokens.some(token => positive(token.balance));
}

function finalizedTrade(operation: string, status: string): boolean {
  return status === "finalized" && (operation === "create" || operation === "fill");
}

/** A finalized Create/Fill, whether freshly submitted or already in history, ends the guide. */
export function demoOnboardingState({ snapshot, history, latestTrade, dismissed }: {
  snapshot: DirectSnapshotDTO | null | undefined;
  history: readonly TradeHistoryEntry[] | null | undefined;
  latestTrade: TradeResult | null | undefined;
  dismissed: boolean;
}): DemoOnboardingState {
  if (dismissed) return "hidden";
  if (latestTrade && finalizedTrade(latestTrade.review.intent.operation, latestTrade.status)) return "hidden";
  if (history?.some(entry => finalizedTrade(entry.operation, entry.status))) return "hidden";
  return demoFundsReady(snapshot) ? "funded" : "unfunded";
}
