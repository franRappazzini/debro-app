export type TradeSide = "buy" | "sell";

export const tradeSides: readonly TradeSide[] = ["buy", "sell"];

/** Presentational only: maps a side to its selected-segment class. */
export function segmentToneClass(side: TradeSide): string {
  return side === "buy" ? "ds-segmented__option--buy" : "ds-segmented__option--sell";
}
