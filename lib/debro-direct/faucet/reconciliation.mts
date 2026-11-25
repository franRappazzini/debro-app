/** Confirmation and reconciliation helpers. Submission is never delivery. */

export type Confirmation = "confirmed" | "failed" | "uncertain";

export interface SignatureStatusLike {
  readonly err: unknown;
  readonly confirmationStatus?: string | null;
}

export function classifySignatureStatus(
  status: SignatureStatusLike | null | undefined,
  rpcFailed = false,
): Confirmation {
  if (rpcFailed || status === null || status === undefined) return "uncertain";
  if (status.err !== null && status.err !== undefined) return "failed";
  return status.confirmationStatus === "confirmed" || status.confirmationStatus === "finalized"
    ? "confirmed"
    : "uncertain";
}

export interface BalanceDelta {
  readonly before: bigint;
  readonly after: bigint;
}

/**
 * Verify exact per-token increases against the expected integer atoms. A
 * partial, missing or unexpected delta is never reported as delivered.
 */
export function verifyDeliveredBalances(
  deltas: Readonly<Record<string, BalanceDelta>>,
  expected: Readonly<Record<string, bigint>>,
): boolean {
  const symbols = Object.keys(expected);
  if (symbols.length === 0) return false;
  return symbols.every((symbol) => {
    const delta = deltas[symbol];
    const amount = expected[symbol];
    return delta !== undefined && amount !== undefined &&
      delta.after >= delta.before && delta.after - delta.before === amount;
  });
}

export type ClaimReconciliation = "delivered" | "failed" | "needs-review";

export function reconcileClaim(
  confirmation: Confirmation,
  balancesVerified: boolean,
): ClaimReconciliation {
  if (confirmation === "failed") return "failed";
  if (confirmation === "confirmed" && balancesVerified) return "delivered";
  return "needs-review";
}
