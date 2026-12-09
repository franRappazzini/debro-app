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

export function isJupiterRouter(value: unknown): value is JupiterRouter {
  return value === "metis" || value === "jupiterz" || value === "dflow" || value === "okx";
}

function readJupiterAmounts(order: Record<string, unknown>) {
  const outputAtoms = atoms(order.outAmount);
  const minimumOutputAtoms = atoms(order.otherAmountThreshold);
  if (BigInt(minimumOutputAtoms) > BigInt(outputAtoms)) throw new Error("invalid-minimum-output");
  return { inputMint: string(order.inputMint), outputMint: string(order.outputMint),
    inputAtoms: atoms(order.inAmount), outputAtoms, minimumOutputAtoms };
}

export function normalizeJupiterAmounts(order: Record<string, unknown>): JupiterAmounts {
  if (!isJupiterRouter(order.router)) throw new Error("unsupported-router");
  return { ...readJupiterAmounts(order), router: order.router };
}

export function normalizeManagedAmounts(order: Record<string, unknown>) {
  if (typeof order.router !== "string" || !/^[a-z][a-z0-9_-]{0,31}$/u.test(order.router)) {
    throw new Error("invalid-field");
  }
  return { ...readJupiterAmounts(order), router: isJupiterRouter(order.router) ? order.router : "unknown" as const };
}

export function slippageFloor(output: bigint, bps: number) {
  return output * BigInt(10_000 - bps) / BigInt(10_000);
}

export function validatePlanningQuote(raw: Record<string, unknown>, request: JupiterQuoteRequest, taker: string | null,
  policy: { maximumSlippageBps: number }, requestedSlippageBps?: number) {
  const quote = normalizeManagedAmounts(raw);
  if (quote.inputMint !== request.inputMint || quote.outputMint !== request.outputMint ||
      quote.inputAtoms !== request.inputAtoms || raw.swapMode !== "ExactIn" || (raw.taker ?? null) !== taker ||
      raw.errorCode != null || raw.error != null || raw.errorMessage != null ||
      raw.referralAccount != null || raw.referralFee != null || raw.payer != null || raw.receiver != null ||
      (taker === null && raw.transaction !== null)) throw new Error("order-intent-mismatch");
  if (typeof raw.priceImpact !== "number" || !Number.isFinite(raw.priceImpact)) throw new Error("policy_price_impact_invalid");
  const slippageBps = integer(raw.slippageBps, 0, 10_000);
  if (slippageBps > (requestedSlippageBps ?? policy.maximumSlippageBps) ||
      slippageBps > policy.maximumSlippageBps || (quote.router === "jupiterz" && slippageBps !== 0)) {
    throw new Error("policy_slippage");
  }
  const minimum = u64(quote.minimumOutputAtoms);
  if (!minimum || minimum < slippageFloor(u64(quote.outputAtoms), slippageBps)) throw new Error("policy_minimum_output");
  return { ...quote, slippageBps };
}

// Route data is provider metadata. Project only display-safe fields without
// interpreting the liquidity graph or requiring a registry of DEX labels.
export function jupiterRouteSummary(value: unknown) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 24).flatMap(step => {
    const label: unknown = step?.swapInfo?.label;
    if (typeof label !== "string" || !/^[a-z0-9 _+.()/-]{1,64}$/iu.test(label)) return [];
    const bps: unknown = step?.bps ?? (typeof step?.percent === "number" ? step.percent * 100 : null);
    return [{ label, bps: typeof bps === "number" && Number.isInteger(bps) && bps > 0 && bps <= 10_000 ? bps : null }];
  });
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

export function jupiterNoRoute(raw: Record<string, unknown>) {
  const error = raw.error ?? raw.errorMessage;
  return (raw.transaction == null || raw.transaction === "") && typeof error === "string" &&
    /^(?:NO_ROUTES_FOUND|COULD_NOT_FIND_ANY_ROUTE|no routes? found|no routes? available|could not find any route)\.?$/iu.test(error);
}

/**
 * A provider-side quote failure is not proof that no route exists: all routers
 * may have failed to answer for this request, and the same request can succeed
 * moments later. Keep it distinct from a definitive no-route response.
 */
export function jupiterQuoteUnavailable(raw: Record<string, unknown>) {
  const error = raw.error ?? raw.errorMessage;
  return (raw.transaction == null || raw.transaction === "") && typeof error === "string" &&
    /^(?:no quote available|failed to get quotes?)\.?$/iu.test(error);
}
