/** Indicative conversion only; settlement remains denominated in exact SOL. */
export function settledCostUsdc(sol: string, prices: { solUsd: number; usdcUsd: number } | undefined): number | null {
  if (!/^(?:0|[1-9]\d*)(?:\.\d{1,9})?$/u.test(sol)) return null;
  if (Number(sol) === 0) return 0;
  if (!prices || !Number.isFinite(prices.solUsd) || prices.solUsd <= 0 || !Number.isFinite(prices.usdcUsd) || prices.usdcUsd <= 0) return null;
  const result = Number(sol) * prices.solUsd / prices.usdcUsd;
  return Number.isFinite(result) && result > 0 ? result : null;
}
