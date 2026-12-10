"use client";

import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip, type TooltipContentProps } from "recharts";
import type { AllocationCategory } from "../home/home-view.mts";

export type AllocationChartDatum = { category: AllocationCategory; label: string; share: number; percent: string };

const categoryColors = {
  stock: "var(--ds-color-category-stock)",
  etf: "var(--ds-color-category-etf)",
} as const;

type AllocationTooltipProps = Pick<TooltipContentProps<number, string>, "active" | "payload">;

function AllocationTooltip({ active, payload }: AllocationTooltipProps) {
  const datum = payload?.[0]?.payload as AllocationChartDatum | undefined;
  if (!active || !datum) return null;
  return (
    <span>
      {datum.label} {datum.percent}
    </span>
  );
}

/**
 * Recharts allocation pie. The parent normalizes the shares and owns the
 * textual legend, so the chart is an enhancement rather than the only way to
 * read a value. `accessibilityLayer` keeps the sectors reachable with the
 * keyboard; the tooltip repeats the exact percentage each sector represents.
 */
export default function AllocationChart({ data, label }: { data: readonly AllocationChartDatum[]; label: string }) {
  const segmented = data.length > 1;
  return (
    <div className="portfolio-allocation__pie" role="group" aria-label={label}>
      <ResponsiveContainer width="100%" height="100%">
        <PieChart accessibilityLayer margin={{ top: 0, right: 0, bottom: 0, left: 0 }}>
          <Pie
            data={[...data]}
            dataKey="share"
            nameKey="label"
            outerRadius="100%"
            isAnimationActive={false}
            stroke={segmented ? "var(--ds-color-surface)" : "none"}
            strokeWidth={segmented ? 1.5 : 0}
          >
            {data.map((datum) => (
              <Cell key={datum.category} fill={categoryColors[datum.category]} />
            ))}
          </Pie>
          <Tooltip content={(props) => <AllocationTooltip active={props.active} payload={props.payload} />} cursor={false} />
        </PieChart>
      </ResponsiveContainer>
    </div>
  );
}
