import { getI18n } from "@/lib/i18n/index.mts";
import { sparklineTrend } from "@/lib/market-data/returns.mts";

export type SparklineProps = {
  /** Provider 7-day series in order; null/absent renders the empty fallback. */
  points: readonly number[] | null | undefined;
};

const width = 104;
const height = 32;
const inset = 2;

const stroke = {
  up: "var(--ds-color-positive)",
  down: "var(--ds-color-negative)",
  flat: "var(--ds-color-text-muted)",
} as const;

/**
 * Compact 7-day trend line for one asset row: one thin line with no dots, axes,
 * grid, legend, fill, animation or tooltip. The accessible name states the
 * series and its first-to-last direction; the exact percentage stays in the
 * adjacent 7d cell because the provider's percentage and series windows can
 * differ. A missing or malformed series renders a subdued em dash in the same
 * slot instead of an invented chart.
 *
 * Minimal inline SVG rather than a per-row Recharts instance: measured over the
 * full 108-asset catalog, Recharts costs ~48 ms of SSR for the charts alone
 * versus ~5 ms for this path, emits an empty wrapper until hydration (a blank
 * cell and layout shift inside a table), and would pull Recharts into the
 * Discover bundle that the existing chart convention deliberately keeps out.
 * The SVG scales responsively through its viewBox with a non-scaling stroke.
 */
export default function Sparkline({ points }: SparklineProps) {
  const { t } = getI18n();
  const trend = sparklineTrend(points);
  if (!points || points.length < 2 || trend === null) {
    return (
      <span className="discover-sparkline discover-sparkline--empty">
        <span aria-hidden="true">—</span>
        <span className="ds-visually-hidden">{t("market.sparklineUnavailable")}</span>
      </span>
    );
  }
  const min = Math.min(...points);
  const max = Math.max(...points);
  const span = max - min || 1;
  const path = points.map((value, index) => {
    const x = (index / (points.length - 1)) * width;
    const y = inset + (1 - (value - min) / span) * (height - inset * 2);
    return `${index === 0 ? "M" : "L"}${x.toFixed(2)},${y.toFixed(2)}`;
  }).join("");
  return (
    <span className="discover-sparkline" role="img" aria-label={t(trend === "up" ? "market.sparklineUp" : trend === "down" ? "market.sparklineDown" : "market.sparklineFlat")}>
      <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" focusable="false" aria-hidden="true">
        <path d={path} fill="none" stroke={stroke[trend]} strokeWidth={1.25} vectorEffect="non-scaling-stroke" strokeLinejoin="round" strokeLinecap="round" />
      </svg>
    </span>
  );
}
