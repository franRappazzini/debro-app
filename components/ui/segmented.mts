export type SegmentKey = "ArrowRight" | "ArrowLeft" | "ArrowDown" | "ArrowUp" | "Home" | "End";

export const segmentKeys: readonly SegmentKey[] = [
  "ArrowRight",
  "ArrowLeft",
  "ArrowDown",
  "ArrowUp",
  "Home",
  "End",
];

export function isSegmentKey(key: string): key is SegmentKey {
  return (segmentKeys as readonly string[]).includes(key);
}

/**
 * Roving-tabindex navigation for a radiogroup. Wraps at both ends and skips
 * disabled options. Returns -1 when no option can receive focus.
 */
export function nextEnabledIndex(
  count: number,
  currentIndex: number,
  key: SegmentKey,
  disabled: readonly boolean[] = [],
): number {
  if (count <= 0) return -1;
  const enabled: number[] = [];
  for (let index = 0; index < count; index += 1) {
    if (disabled[index] !== true) enabled.push(index);
  }
  if (enabled.length === 0) return -1;
  if (key === "Home") return enabled[0];
  if (key === "End") return enabled[enabled.length - 1];
  const position = enabled.indexOf(currentIndex);
  const delta = key === "ArrowRight" || key === "ArrowDown" ? 1 : -1;
  if (position === -1) return enabled[0];
  return enabled[(position + delta + enabled.length) % enabled.length];
}
