import { getI18n } from "@/lib/i18n/index.mts";
import type { AllocationSegment } from "../home/home-view.mts";

const categoryLabels = {
  stock: "home.allocation.stock",
  etf: "home.allocation.etf",
} as const;

const SIZE = 100;
const CENTER = SIZE / 2;
const RADIUS = SIZE / 2;

function pointAt(percentage: number) {
  const angle = ((percentage / 100) * 360 - 90) * (Math.PI / 180);
  return {
    x: CENTER + RADIUS * Math.cos(angle),
    y: CENTER + RADIUS * Math.sin(angle),
  };
}

function slicePath(start: number, end: number) {
  const from = pointAt(start);
  const to = pointAt(end);
  const largeArc = end - start > 50 ? 1 : 0;
  return `M ${CENTER} ${CENTER} L ${from.x.toFixed(3)} ${from.y.toFixed(3)} A ${RADIUS} ${RADIUS} 0 ${largeArc} 1 ${to.x.toFixed(3)} ${to.y.toFixed(3)} Z`;
}

function layoutSlices(segments: readonly AllocationSegment[]) {
  const usable = segments.filter((segment) => Number.isFinite(segment.percentage) && segment.percentage > 0);
  const total = usable.reduce((sum, segment) => sum + segment.percentage, 0);
  let cursor = 0;
  const slices = usable.map((segment) => {
    const start = cursor;
    const share = (segment.percentage / total) * 100;
    cursor += share;
    return { category: segment.category, start, end: cursor, share: share / 100 };
  });
  return { total, slices };
}

/**
 * Compact allocation pie. Geometry is normalized to the sum of positive
 * segments so an incomplete input can never imply a fuller allocation than the
 * values support. The SVG carries a text alternative and the legend repeats
 * every label and percentage, so meaning never depends on colour alone.
 */
export default function AllocationPie({ segments }: { segments: readonly AllocationSegment[] }) {
  const { t, number } = getI18n();
  const { total, slices } = layoutSlices(segments);
  if (total <= 0) return null;

  const percent = (fraction: number) => number(fraction, { style: "percent", maximumFractionDigits: 0 });
  const summary = slices
    .map((slice) => `${t(categoryLabels[slice.category])} ${percent(slice.share)}`)
    .join(", ");

  return (
    <div className="portfolio-allocation__chart">
      <svg
        className={`portfolio-allocation__pie${slices.length > 1 ? " portfolio-allocation__pie--segmented" : ""}`}
        viewBox={`0 0 ${SIZE} ${SIZE}`}
        role="img"
        aria-label={`${t("home.allocation.label")}: ${summary}`}
        focusable="false"
      >
        {slices.map((slice) =>
          slice.end - slice.start >= 99.999 ? (
            <circle
              key={slice.category}
              className="portfolio-allocation__slice"
              data-category={slice.category}
              cx={CENTER}
              cy={CENTER}
              r={RADIUS}
            />
          ) : (
            <path
              key={slice.category}
              className="portfolio-allocation__slice"
              data-category={slice.category}
              d={slicePath(slice.start, slice.end)}
            />
          ),
        )}
      </svg>
      <ul className="portfolio-allocation__legend">
        {slices.map((slice) => (
          <li key={slice.category}>
            <span className="portfolio-allocation__swatch" data-category={slice.category} aria-hidden="true" />
            <span className="portfolio-allocation__label">{t(categoryLabels[slice.category])}</span>
            <span className="portfolio-allocation__percent">{percent(slice.share)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
