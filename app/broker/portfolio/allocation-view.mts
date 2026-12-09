import type { AllocationCategory, AllocationSegment } from "../home/home-view.mts";

export type AllocationSlice = { category: AllocationCategory; share: number };

/**
 * Normalizes allocation segments to the sum of their positive values so an
 * incomplete input can never imply a fuller allocation than the values support.
 * Non-finite and non-positive segments are dropped instead of being rounded to
 * a misleading zero-width slice; the caller decides how to present a total of 0.
 */
export function allocationSlices(segments: readonly AllocationSegment[]): { total: number; slices: AllocationSlice[] } {
  const usable = segments.filter((segment) => Number.isFinite(segment.percentage) && segment.percentage > 0);
  const total = usable.reduce((sum, segment) => sum + segment.percentage, 0);
  const slices = usable.map((segment) => ({ category: segment.category, share: segment.percentage / total }));
  return { total, slices };
}
