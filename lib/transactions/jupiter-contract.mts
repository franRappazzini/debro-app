import { integer, u64 } from "./amounts.mts";

/** A normalized quote is never authorization to sign. */
export type JupiterRouter = "metis" | "jupiterz" | "dflow" | "okx";
type JupiterAmounts = {
  readonly router: JupiterRouter;
  readonly inputMint: string;
  readonly outputMint: string;
  readonly inputAtoms: string;
  readonly outputAtoms: string;
  readonly minimumOutputAtoms: string;
};

export interface JupiterOrder extends JupiterAmounts {
  readonly requestId: string;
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

export type JupiterQuoteRequest = {
  readonly inputMint: string;
  readonly outputMint: string;
  readonly inputAtoms: string;
};

export function exactInOrderParams({ inputMint, outputMint, inputAtoms }: JupiterQuoteRequest) {
  return new URLSearchParams({
    inputMint,
    outputMint,
    amount: inputAtoms,
    swapMode: "ExactIn",
    maxSupportedTransactionVersion: "0",
  });
}

export function jupiterResponseObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid-order");
  return value as Record<string, unknown>;
}

function isJupiterRouter(value: unknown): value is JupiterRouter {
  return value === "metis" || value === "jupiterz" || value === "dflow" || value === "okx";
}

export function normalizeJupiterAmounts(order: Record<string, unknown>): JupiterAmounts {
  if (!isJupiterRouter(order.router)) throw new Error("unsupported-router");
  const outputAtoms = atoms(order.outAmount);
  const minimumOutputAtoms = atoms(order.otherAmountThreshold);
  if (BigInt(minimumOutputAtoms) > BigInt(outputAtoms)) throw new Error("invalid-minimum-output");
  return { router: order.router, inputMint: string(order.inputMint), outputMint: string(order.outputMint),
    inputAtoms: atoms(order.inAmount), outputAtoms, minimumOutputAtoms };
}

export function normalizeJupiterOrder(value: unknown, now: number): JupiterOrder {
  const order = jupiterResponseObject(value);
  if (order.expireAt !== undefined && (typeof order.expireAt !== "string" || !Number.isFinite(Date.parse(order.expireAt)) || Date.parse(order.expireAt) <= now)) throw new Error("expired-order");
  if (order.transaction !== null && typeof order.transaction !== "string") throw new Error("missing-transaction-field");
  if (order.transaction && order.transactionVersion !== 0) throw new Error("unsupported-transaction-version");
  return { ...normalizeJupiterAmounts(order), requestId: string(order.requestId), transaction: order.transaction || null,
    transactionVersion: order.transaction ? 0 : null, eligibleForExecution: false };
}

export function jupiterExpiry(value: unknown): number {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/u.test(value)) {
    throw new Error("invalid-expiry");
  }
  const date = value.slice(0, 10);
  if (new Date(date + "T00:00:00Z").toISOString().slice(0, 10) !== date) throw new Error("invalid-expiry");
  return integer(Date.parse(value), 0);
}

// Synthetic Swap V2 fixture program. Actual router instructions never qualify
// for fixture economics or the fixture execute path.
export const OFFLINE_SWAP_FIXTURE_PROGRAM = "cGfHiC6Kgg3FpFZvgwGcswsCRtp4aBP2fzuXRQPizuN";
