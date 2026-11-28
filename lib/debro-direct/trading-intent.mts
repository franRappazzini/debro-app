import { isValidSolanaAddress } from "./address.mts";

export type Side = "ask" | "bid";
export type DirectIntent =
  | { operation: "setup" }
  | { operation: "create"; side: Side; price: string; lots: string }
  | { operation: "fill"; order: string; side: Side; price: string; lots: string }
  | { operation: "cancel"; order: string };

export type TradeStatus = "prepared" | "signing" | "pending" | "finalized" | "failed";
export type TradeChainStatus = "confirmed" | "verifying" | "unavailable";
export type TradeReview = {
  wallet: string;
  intent: DirectIntent;
  maker: string;
  order: string | null;
  baseAtoms: string | null;
  quoteAtoms: string | null;
  refundAtoms: string | null;
  refundMint: string | null;
  setupAccounts: number;
  makerState: string | null;
  fee: string;
  rent: string;
  sol: string;
  /** Set only when a verified atomic transaction needs the legacy two-step flow. */
  atomicFallback?: "wire-limit" | "compute-budget";
};
export type TradeResult = {
  id: string;
  status: TradeStatus;
  signature: string | null;
  review: TradeReview;
  closesOrder?: boolean;
  refundAtoms?: string;
  /** The user's original intent, attached server-side to a verified fallback setup trade. */
  followUp?: DirectIntent | null;
  setupId?: string;
  chainStatus?: TradeChainStatus;
};

// Keep fictional-token exposure bounded per operation, with exact integer arithmetic.
export const MAX_TRADE_ATOMS = BigInt(1_000_000_000);

export function parseIntent(value: unknown): DirectIntent | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { operation, side, price, lots, order } = value as Record<string, unknown>;
  const size = Object.keys(value).length;
  if (operation === "setup" && size === 1) return { operation };
  if (operation === "cancel" && size === 2 && isValidSolanaAddress(order)) return { operation, order };
  if (side !== "ask" && side !== "bid") return null;
  if (!positiveInteger(price) || !positiveInteger(lots)) return null;
  if (operation === "create" && size === 4) return { operation, side, price, lots };
  if (operation === "fill" && size === 5 && isValidSolanaAddress(order)) return { operation, order, side, price, lots };
  return null;
}

function positiveInteger(value: unknown): value is string {
  return typeof value === "string" && /^[1-9][0-9]{0,9}$/u.test(value) && BigInt(value) <= MAX_TRADE_ATOMS;
}

/** A price is entered in dUSDC per lot, the unit used by the deployed program. */
export function decimalPriceToAtoms(value: string): string | null {
  if (!/^(?:0|[1-9][0-9]{0,3})(?:\.[0-9]{1,6})?$/u.test(value)) return null;
  const [whole, fraction = ""] = value.split(".");
  const atoms = BigInt(whole) * BigInt(1_000_000) + BigInt(fraction.padEnd(6, "0"));
  return atoms > BigInt(0) && atoms <= MAX_TRADE_ATOMS ? String(atoms) : null;
}
