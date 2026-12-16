"use client";

import dynamic from "next/dynamic";
import Skeleton from "@/components/ui/Skeleton";
import { getI18n } from "@/lib/i18n/index.mts";
import type { AllocationSegment } from "../home/home-view.mts";
import { allocationSlices } from "./allocation-view.mts";

const categoryLabels = {
  stock: "home.allocation.stock",
  etf: "home.allocation.etf",
} as const;

// Recharts is fetched only when an allocation actually exists, so an empty,
// unvalued or wallet-less portfolio never pays for the chart library.
const AllocationChart = dynamic(() => import("./allocation-chart"), {
  ssr: false,
  loading: () => <Skeleton width={112} height={112} radius="pill" />,
});

/**
 * Compact allocation pie. The legend repeats every label and percentage and the
 * chart carries a summary label, so meaning never depends on colour alone.
 */
export default function AllocationPie({ segments }: { segments: readonly AllocationSegment[] }) {
  const { t, number } = getI18n();
  const { total, slices } = allocationSlices(segments);
  if (total <= 0) return null;

  const percent = (fraction: number, digits = 0) =>
    number(fraction, { style: "percent", maximumFractionDigits: digits });
  const summary = slices.map((slice) => `${t(categoryLabels[slice.category])} ${percent(slice.share)}`).join(", ");
  const data = slices.map((slice) => ({
    category: slice.category,
    label: t(categoryLabels[slice.category]),
    share: slice.share,
    percent: percent(slice.share, 1),
  }));

  return (
    <div className="portfolio-allocation__chart">
      <AllocationChart data={data} label={`${t("home.allocation.label")}: ${summary}`} />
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
