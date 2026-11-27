const sampleEnd = Date.UTC(2026, 10, 25, 20);
const hour = 3_600_000;
const day = 24 * hour;
const durations = { "1D": day, "1W": 7 * day, "1M": 30 * day, "3M": 90 * day, "1Y": 365 * day };
export type DemoRange = keyof typeof durations;
export const demoRanges = Object.keys(durations) as DemoRange[];

function samplePrice(daysBeforeEnd: number) {
  return 10.18 - daysBeforeEnd * 0.0012
    + 0.16 * Math.sin(daysBeforeEnd / 16)
    + 0.09 * Math.sin(daysBeforeEnd * 0.61)
    + 0.05 * Math.sin(daysBeforeEnd * 8.9)
    + 0.03 * Math.sin(daysBeforeEnd * 44.1)
    + 0.018 * Math.sin(daysBeforeEnd * 131.3);
}

export const demoPriceSeries = Object.fromEntries(demoRanges.map(range => [
  range,
  Array.from({ length: 73 }, (_, index) => {
    const offset = durations[range] * (1 - index / 72);
    return { time: sampleEnd - offset, price: samplePrice(offset / day) };
  }),
])) as Record<DemoRange, { time: number; price: number }[]>;
