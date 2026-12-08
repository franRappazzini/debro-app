"use client";

import { Bar, BarChart, CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

export type FinancialChartPoint = { label: string; value: number | null };

function format(value: number, unit: string): string {
  if (unit === "percent") return `${new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 }).format(value)}%`;
  if (unit === "ratio") return new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }).format(value);
  if (unit === "USD/shares") return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value);
  if (unit === "shares") return new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(value);
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", notation: "compact", maximumFractionDigits: 2 }).format(value);
}

/**
 * Recharts is lazy-loaded through its own module so Home, Portfolio, Discover,
 * trading and the initial market chart never acquire it.
 */
export default function FinancialChart({ points, unit, kind, label }: {
  points: FinancialChartPoint[];
  unit: string;
  kind: "bar" | "line";
  label: string;
}) {
  const common = {
    data: points,
    margin: { top: 8, right: 8, bottom: 0, left: 0 },
    accessibilityLayer: true,
  } as const;
  const axes = (
    <>
      <CartesianGrid vertical={false} stroke="var(--ds-color-border)" />
      <XAxis dataKey="label" tickLine={false} axisLine={false} minTickGap={16} tick={{ fontSize: 12, fill: "var(--ds-color-text-muted)" }} />
      <YAxis width={72} tickLine={false} axisLine={false} tickFormatter={(value) => format(Number(value), unit)} tick={{ fontSize: 12, fill: "var(--ds-color-text-muted)" }} />
      <Tooltip formatter={(value) => format(Number(value), unit)} labelFormatter={(value) => String(value)} />
      <ReferenceLine y={0} stroke="var(--ds-color-border-strong)" />
    </>
  );
  return (
    <div className="detail-financials-chart" style={{ width: "100%", height: 280 }}>
      <span className="ds-visually-hidden">{label}</span>
      <ResponsiveContainer width="100%" height="100%">
        {kind === "line" ? (
          <LineChart {...common}>
            {axes}
            <Line type="linear" dataKey="value" stroke="var(--ds-color-brand)" strokeWidth={2} dot={{ r: 3 }} activeDot={{ r: 5 }} connectNulls={false} isAnimationActive={false} />
          </LineChart>
        ) : (
          <BarChart {...common}>
            {axes}
            <Bar dataKey="value" fill="var(--ds-color-brand)" radius={[2, 2, 0, 0]} isAnimationActive={false} />
          </BarChart>
        )}
      </ResponsiveContainer>
    </div>
  );
}
