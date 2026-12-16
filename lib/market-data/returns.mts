/** Bounded 7-day sparkline: the provider sends roughly hourly points. */
export const sparklineMaxPoints = 168;

/**
 * Keep a finite, positive provider series in order, decimated to a bounded
 * number of points. Nothing is interpolated, reordered or stitched with another
 * series; an absent, empty or malformed series stays null rather than becoming
 * a fabricated flat line.
 */
export function normalizeSparkline(value: unknown): number[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  if (!value.every(point => typeof point === "number" && Number.isFinite(point) && point > 0)) return null;
  const points = value as number[];
  if (points.length <= sparklineMaxPoints) return [...points];
  return Array.from({ length: sparklineMaxPoints }, (_, index) =>
    points[Math.round((index * (points.length - 1)) / (sparklineMaxPoints - 1))]);
}

export type SparklineTrend = "up" | "down" | "flat";

/** Direction from the first to the last valid value; flat stays neutral. */
export function sparklineTrend(points: readonly number[] | null | undefined): SparklineTrend | null {
  if (!points || points.length < 2) return null;
  const first = points[0], last = points[points.length - 1];
  if (!Number.isFinite(first) || !Number.isFinite(last)) return null;
  return last > first ? "up" : last < first ? "down" : "flat";
}
