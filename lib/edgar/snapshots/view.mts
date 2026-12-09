import type { Source } from "../normalization/model.mts";
import type { Point } from "../fundamentals/engine.mts";
import type { Period } from "../normalization/model.mts";

export type CompactNode = {
  id: string;
  period: Period;
  value: number | null;
  status: Point["status"];
  unit: string;
  scope: string;
  formulaId: number;
  sources: number[];
  inputs: number[];
};
export type CompactFundamentals = {
  schemaVersion: string;
  methodologyVersion: string;
  issuer: { cik: string; name?: string; entityType?: string | null; fiscalYearEnd?: string | null };
  currency: string;
  asOf: string;
  fetchedAt: string;
  metadata: Record<string, { id: string; label: string; unit: string }>;
  annual: Record<string, number[]>;
  quarterly: Record<string, number[]>;
  ttm: Record<string, number[]>;
  currentTtm: Record<string, number | null>;
  priorTtm: Record<string, number | null>;
  nodes: CompactNode[];
  sources: Source[];
  formulas: string[];
};
export type Mode = "annual" | "quarterly" | "ttm";
export type SeriesPoint = { period: Period; value: number | null; status: Point["status"]; unit: string };

export const statementMetrics = {
  income: ["revenue", "grossProfit", "operatingIncome", "netIncome", "consolidatedNetIncome", "dilutedEps", "dilutedShares"],
  balance: ["assets", "liabilities", "equity", "currentAssets", "currentLiabilities", "cash", "sharesOutstanding"],
  cashFlow: ["operatingCashFlow", "capexPpe", "capitalizedSoftware", "capitalizedIntangibles", "fcfPpe"],
  ratios: ["grossMargin", "operatingMargin", "netMargin", "fcfMargin", "currentRatio", "revenueGrowth", "netIncomeGrowth", "roa", "roe"],
} as const;

export function resolveNode(data: CompactFundamentals, index: number | null | undefined): SeriesPoint | null {
  if (index === null || index === undefined) return null;
  const node = data.nodes[index];
  if (!node) return null;
  return { period: node.period, value: node.value, status: node.status, unit: node.unit };
}

/** Resolve every metric series for one statement view from the compact node table. */
export function seriesFor(data: CompactFundamentals, mode: Mode): Record<string, SeriesPoint[]> {
  const series: Record<string, SeriesPoint[]> = {};
  for (const [metric, indexes] of Object.entries(data[mode] ?? {})) {
    series[metric] = indexes.map((index) => resolveNode(data, index)).filter((point): point is SeriesPoint => point !== null);
  }
  return series;
}

/** Latest point per metric for the current TTM window, when the engine supplied it. */
export function currentTtmPoints(data: CompactFundamentals): Record<string, SeriesPoint | null> {
  const points: Record<string, SeriesPoint | null> = {};
  for (const [metric, index] of Object.entries(data.currentTtm ?? {})) points[metric] = resolveNode(data, index);
  return points;
}

export function metricUnit(data: CompactFundamentals, metric: string): string {
  return data.metadata?.[metric]?.unit ?? "USD";
}

export function hasMode(data: CompactFundamentals, mode: Mode): boolean {
  return Object.values(data[mode] ?? {}).some((indexes) => indexes.some((index) => isReported(resolveNode(data, index))));
}

const shortDate = (end: string) => {
  const date = new Date(`${end}T00:00:00Z`);
  return Number.isNaN(date.getTime()) ? end : new Intl.DateTimeFormat("en-US", { month: "short", year: "numeric", timeZone: "UTC" }).format(date);
};

/** Fiscal label when the filing establishes it; otherwise an explicit end-date label. */
export function periodLabel(period: Period): string {
  const fiscal = period.fiscalLabel?.trim() || null;
  if (period.kind === "annual") return fiscal ?? shortDate(period.end);
  if (period.kind === "ttm") return fiscal ? `TTM ${fiscal}` : `TTM ${shortDate(period.end)}`;
  if (period.kind === "quarter") return `${fiscal ?? shortDate(period.end)}${period.quarter ? ` Q${period.quarter}` : ""}`;
  return fiscal ?? shortDate(period.end);
}

export function periodEnd(period: Period): string {
  return period.end.slice(0, 10);
}

/** Chart axis labels must identify the exact window; fiscal labels repeat within a year. */
export function periodAxisLabel(period: Period, formatEnd: (end: string) => string): string {
  const end = formatEnd(period.end.slice(0, 10));
  return period.kind === "ttm" ? `TTM ${end}` : end;
}

export function isReported(point: SeriesPoint | null): point is SeriesPoint & { value: number } {
  return point !== null && point.value !== null && (point.status === "reported" || point.status === "derived");
}

/** Use periods with evidence in the selected metrics, retaining gaps in other rows. */
export function periodAxis(series: Record<string, SeriesPoint[]>, fallback: readonly string[]): SeriesPoint[] {
  const periods = new Map<string, SeriesPoint>();
  for (const metric of fallback) {
    for (const point of series[metric] ?? []) if (isReported(point) && !periods.has(point.period.end)) periods.set(point.period.end, point);
  }
  return [...periods.values()].sort((a, b) => a.period.end.localeCompare(b.period.end));
}
