/**
 * Presentation-only decisions for a reviewed order. Nothing here feeds back
 * into approval, consent or execution: the caller keeps rendering the exact
 * server-validated values and the existing confirmation binding.
 */

export type ReviewCosts = {
  total: string;
  sponsored: boolean;
  additional: string | null;
  additionalSol?: string;
  setup: string | null;
  setupSol?: string;
  setupRequired: boolean;
  network: string | null;
  networkSol?: string;
  tradingRate?: string;
};

export type ReviewAmounts = {
  direction: "buy" | "sell";
  input: string;
  output: string;
  minimum: string;
  verifiedTotal?: string;
  costs?: ReviewCosts;
};

export type ReviewCostValue =
  | { usdc: { value: string; digits: number | "below" }; sol?: string }
  | { usdc?: undefined; sol: string };

/**
 * The one prominent amount. A buy shows the exact authorized USDC debit when
 * the validated presentation provides it, otherwise the entered amount. A sell
 * always shows the exact asset quantity being sold.
 */
export function reviewPrimary(review: ReviewAmounts) {
  if (review.direction === "sell") return { key: "investment.sellAmount" as const, value: review.input, cash: false };
  const total = review.costs?.total ?? review.verifiedTotal;
  return total === undefined
    ? { key: "investment.buyAmount" as const, value: review.input, cash: true }
    : { key: "investment.usdcDebit" as const, value: total, cash: true };
}

/**
 * The enforceable floor, labelled as verified only when a validated review
 * supplied it. A zero floor is omitted rather than presented as a guarantee.
 */
export function reviewMinimum(review: ReviewAmounts) {
  if (review.minimum === "0") return null;
  const verified = Boolean(review.costs || review.verifiedTotal);
  return {
    key: review.direction === "buy"
      ? verified ? "investment.verifiedMinimumShares" as const : "investment.minimumShares" as const
      : verified ? "investment.verifiedMinimumProceeds" as const : "investment.minimumProceeds" as const,
    value: review.minimum,
  };
}

export type ReviewTotalRow =
  | { key: "investment.totalBuy" | "investment.totalSell"; value: string }
  | { key: "investment.totalBuy" | "investment.totalSell"; unconfirmed: true };

/**
 * A remaining total row only when it adds a genuinely different amount. The
 * primary amount already is the total for a validated plan, and the estimate
 * row already carries the sell proceeds.
 */
export function reviewTotalRow(review: ReviewAmounts): ReviewTotalRow | null {
  if (review.costs) return null;
  const primary = reviewPrimary(review).value;
  if (review.verifiedTotal !== undefined) {
    if (review.verifiedTotal === primary || review.verifiedTotal === review.output) return null;
    return { key: review.direction === "buy" ? "investment.totalBuy" as const : "investment.totalSell" as const, value: review.verifiedTotal };
  }
  return { key: review.direction === "buy" ? "investment.totalBuy" as const : "investment.totalSell" as const, unconfirmed: true };
}

/**
 * Additional cost evidence. The USDC presentation estimate stays primary and
 * the exact SOL amount remains separately reachable. Very small nonzero USDC
 * amounts keep nine decimals or an explicit lower bound instead of rounding to
 * zero/free.
 */
export function reviewCost(value: string | null, sol?: string): ReviewCostValue | null {
  const exactSol = sol !== undefined && Number(sol) > 0 ? sol : undefined;
  if (value === null) return exactSol === undefined ? null : { sol: exactSol };
  const n = Number(value);
  if (!(n > 0)) return exactSol === undefined ? null : { sol: exactSol };
  if (n < 0.000000001) return { usdc: { value, digits: "below" }, sol: exactSol };
  const digits = n >= 0.01 ? 2 : n >= 0.000001 ? 6 : 9;
  return { usdc: { value, digits }, sol: exactSol };
}
