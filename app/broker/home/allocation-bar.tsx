import { getI18n } from "@/lib/i18n/index.mts";
import type { AllocationSegment } from "./home-view.mts";

const categoryLabels = {
  stock: "home.allocation.stock",
  etf: "home.allocation.etf",
} as const;

/**
 * Thin segmented allocation bar. This is a compact indicator, not a data
 * visualization, so it stays native instead of loading Recharts (issue #221).
 * The bar is decorative; the legend carries the category labels and
 * percentages so meaning never depends on colour alone.
 */
export default function AllocationBar({ segments }: { segments: readonly AllocationSegment[] }) {
  const { t, number } = getI18n();
  return (
    <div className="home-allocation">
      <p className="ds-visually-hidden">{t("home.allocation.label")}</p>
      <div className="home-allocation__bar" aria-hidden="true">
        {segments.map((segment) => (
          <span
            key={segment.category}
            className="home-allocation__segment"
            data-category={segment.category}
            style={{ width: `${segment.percentage}%` }}
          />
        ))}
      </div>
      <ul className="home-allocation__legend">
        {segments.map((segment) => (
          <li key={segment.category}>
            <span className="home-allocation__swatch" data-category={segment.category} aria-hidden="true" />
            <span>{t(categoryLabels[segment.category])}</span>
            <span className="home-allocation__percent">
              {number(segment.percentage / 100, { style: "percent", maximumFractionDigits: 0 })}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
