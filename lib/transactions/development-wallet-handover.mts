import type { Slot } from "@solana/kit";
import { u64 } from "./amounts.mts";

/** Recorded by the Owner after reviewing the frozen deployment's private evidence. */
export type DevelopmentWalletHandover = {
  readonly intakeStopped: boolean;
  readonly dispatchStopped: boolean;
  readonly signingWindowsClosed: boolean;
  readonly outstandingAttempts: "resolved" | "unresolved";
  readonly finalizedSlot: string;
};

export function developmentHandoverSlot(evidence: DevelopmentWalletHandover): Slot | null {
  if (evidence.intakeStopped !== true || evidence.dispatchStopped !== true ||
      evidence.signingWindowsClosed !== true || evidence.outstandingAttempts !== "resolved" ||
      typeof evidence.finalizedSlot !== "string" || !/^[1-9][0-9]{0,19}$/u.test(evidence.finalizedSlot)) return null;
  try {
    return u64(evidence.finalizedSlot) as Slot;
  } catch {
    return null;
  }
}

export function developmentBalanceFloor(handover: Slot, wallet: Slot | null): Slot {
  return wallet !== null && wallet > handover ? wallet : handover;
}

export function allowsDevelopmentOperation(mode: "intake" | "recovery", action: unknown) {
  if (action === "current" || action === "status") return true;
  return mode === "intake" && (action === "approve" || action === "sign" || action === "submit" ||
    action === "dismiss" || action === "decline" || action === "signing-diagnostic");
}
