import { address } from "@solana/kit";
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
  readonly expiresAt: number | null;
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
  const expiresAt = order.expireAt == null ? null : jupiterExpiry(order.expireAt, order.router);
  if (expiresAt !== null && expiresAt <= now) throw new Error("expired-order");
  if (order.transaction !== null && typeof order.transaction !== "string") throw new Error("missing-transaction-field");
  if (order.transaction && order.transactionVersion !== undefined && order.transactionVersion !== 0) throw new Error("unsupported-transaction-version");
  return { ...normalizeJupiterAmounts(order), requestId: jupiterRequestId(order.requestId), expiresAt, transaction: order.transaction || null,
    transactionVersion: order.transaction ? 0 : null, eligibleForExecution: false };
}

export function jupiterRequestId(value: unknown): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,128}$/u.test(value)) throw new Error("invalid-request-id");
  return value;
}

export function jupiterPayer(value: unknown): string | null {
  if (value == null) return null;
  if (typeof value !== "string") throw new Error("invalid-payer-metadata");
  return address(value);
}

export function jupiterNetworkCosts(raw: Record<string, unknown>) {
  function cost(amount: unknown, payer: unknown) {
    return { lamports: amount == null ? null : integer(amount, 0), payer: jupiterPayer(payer) };
  }
  if (raw.gasless != null && typeof raw.gasless !== "boolean") throw new Error("invalid-gasless");
  return {
    signature: cost(raw.signatureFeeLamports, raw.signatureFeePayer),
    priority: cost(raw.prioritizationFeeLamports, raw.prioritizationFeePayer),
    rent: cost(raw.rentFeeLamports, raw.rentFeePayer),
    gasless: typeof raw.gasless === "boolean" ? raw.gasless : null,
  };
}

export function jupiterExpiry(value: unknown, router?: unknown): number {
  // JupiterZ supplies a Unix-seconds string for RFQ orders.
  if (router === "jupiterz" && typeof value === "string" && /^[1-9][0-9]{9}$/u.test(value)) {
    return Number(value) * 1000;
  }
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/u.test(value)) {
    throw new Error("invalid-expiry");
  }
  const date = value.slice(0, 10);
  const midnight = Date.parse(date + "T00:00:00Z");
  if (!Number.isFinite(midnight) || new Date(midnight).toISOString().slice(0, 10) !== date || Number(value.slice(11, 13)) > 23) throw new Error("invalid-expiry");
  return integer(Date.parse(value), 0);
}

// Synthetic Swap V2 fixture program. Actual router instructions never qualify
// for fixture economics or the fixture execute path.
export const OFFLINE_SWAP_FIXTURE_PROGRAM = "cGfHiC6Kgg3FpFZvgwGcswsCRtp4aBP2fzuXRQPizuN";
