/**
 * Chooses how the Asset Detail side column behaves at its current size.
 *
 * - `none`: single-column layout; the ticket keeps its normal document flow.
 * - `column`: the ticket and Market info both fit; the whole column is sticky.
 * - `ticket`: the ticket fits but Market info does not; Market info scrolls in
 *   the remaining space while the ticket stays pinned.
 * - `pinned`: the ticket does not fit (or Market info would be unusable); the
 *   ticket stays pinned and scrolls internally, and Market info moves below the
 *   page content instead of displacing Buy/Sell.
 */
export type DetailSideMode = "none" | "column" | "ticket" | "pinned";

export const detailSideGap = 12;
/** Below this, an independently scrolling Market info region is not usable. */
export const detailSideMinimumMarketHeight = 96;

export function detailSideMode({ sideLayout, available, ticketHeight, marketHeight }: {
  sideLayout: boolean;
  available: number;
  ticketHeight: number;
  marketHeight: number;
}): DetailSideMode {
  if (!sideLayout || ticketHeight <= 0 || available <= 0) return "none";
  const marketSpace = marketHeight > 0 ? marketHeight + detailSideGap : 0;
  if (ticketHeight + marketSpace <= available) return "column";
  if (ticketHeight <= available &&
      available - ticketHeight - (marketHeight > 0 ? detailSideGap : 0) >= detailSideMinimumMarketHeight) return "ticket";
  return "pinned";
}
