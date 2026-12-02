import { u64 } from "./amounts.mts";

/** Offline parsing only. A normalized quote is never authorization to sign. */
export type JupiterRouter = "metis" | "jupiterz" | "dflow" | "okx";
export interface JupiterOrder {
  readonly router: JupiterRouter;
  readonly requestId: string;
  readonly inputMint: string;
  readonly outputMint: string;
  readonly inputAtoms: string;
  readonly outputAtoms: string;
  readonly minimumOutputAtoms: string;
  readonly transaction: string | null;
  readonly transactionVersion: 0 | null;
  readonly eligibleForExecution: false;
}

function atoms(value: unknown): string {
  return String(u64(value));
}
function string(value: unknown): string {
  if (typeof value !== "string" || value.length === 0) throw new Error("invalid-field");
  return value;
}

export function normalizeJupiterOrder(value: unknown, now: number): JupiterOrder {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid-order");
  const order = value as Record<string, unknown>;
  if (!["metis", "jupiterz", "dflow", "okx"].includes(String(order.router))) throw new Error("unsupported-router");
  if (order.expireAt !== undefined && (typeof order.expireAt !== "string" || !Number.isFinite(Date.parse(order.expireAt)) || Date.parse(order.expireAt) <= now)) throw new Error("expired-order");
  if (order.transaction !== null && typeof order.transaction !== "string") throw new Error("missing-transaction-field");
  if (order.transaction && order.transactionVersion !== 0) throw new Error("unsupported-transaction-version");
  const outputAtoms = atoms(order.outAmount);
  const minimumOutputAtoms = atoms(order.otherAmountThreshold);
  if (BigInt(minimumOutputAtoms) > BigInt(outputAtoms)) throw new Error("invalid-minimum-output");
  return { router: order.router as JupiterRouter, requestId: string(order.requestId), inputMint: string(order.inputMint),
    outputMint: string(order.outputMint), inputAtoms: atoms(order.inAmount), outputAtoms, minimumOutputAtoms,
    transaction: order.transaction || null, transactionVersion: order.transaction ? 0 : null,
    eligibleForExecution: false };
}

// Synthetic Swap V2 fixture program. Actual router instructions never qualify
// for fixture economics or the fixture execute path.
export const OFFLINE_SWAP_FIXTURE_PROGRAM = "cGfHiC6Kgg3FpFZvgwGcswsCRtp4aBP2fzuXRQPizuN";
