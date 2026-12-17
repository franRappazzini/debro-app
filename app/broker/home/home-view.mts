import type { Asset } from "@/lib/xstocks/catalog.mts";
import type { MarketChange } from "@/lib/portfolio/view.mts";
import { sortFinancialRows } from "../sorting.mts";

export type PortfolioViewState = "loading" | "disabled" | "unavailable" | "stale" | "select" | "noWallet" | "holdings" | "empty";

export type AllocationCategory = "stock" | "etf";
export type AllocationSegment = { category: AllocationCategory; percentage: number };
export type AllocationInput = { asset: Pick<Asset, "type">; value: number | null };

export type InvestedView =
  | { kind: "loading" }
  | { kind: "disabled" | "unavailable" | "select" }
  | { kind: "empty"; checkedAt: number | null }
  | { kind: "value"; total: number; allocation: readonly AllocationSegment[] | null; checkedAt: number | null; lastKnown?: LastKnownValuation }
  | { kind: "partial"; checkedAt: number | null }
  | { kind: "stale"; checkedAt: number | null; total?: number; lastKnown?: LastKnownValuation };

/** A compatible but aged valuation observation kept for display, never as current. */
export type LastKnownValuation = { at: number | null };

export type PositionRow = { network?: "mainnet" | "devnet"; asset: Asset; quantity: string; value: number | null; change?: MarketChange | null; valuationLastKnown?: boolean };

export type PositionsView =
  | { kind: "loading" }
  | { kind: "disabled" | "unavailable" | "select" }
  | { kind: "noWallet" }
  | { kind: "empty" }
  | { kind: "stale" | "rows"; rows: readonly PositionRow[] };

export type MarketRow = { asset: Pick<Asset, "id" | "ticker" | "name" | "logo">; priceUsd: number | null; priceText?: string; changeValue?: string | null; scopeLabel?: string };

/**
 * Allocation is shown only when the complete portfolio is valued with existing
 * stock/ETF classifications. Partial, unknown or zero-value portfolios
 * omit it rather than inventing a category or a subtotal.
 */
export function allocationSegments(rows: readonly AllocationInput[], total: number | null): AllocationSegment[] | null {
  if (total === null || !Number.isFinite(total) || total <= 0 || rows.length === 0) return null;
  let stocks = 0;
  let etfs = 0;
  for (const row of rows) {
    if (row.asset.type !== "stock" && row.asset.type !== "etf") return null;
    if (row.value === null || !Number.isFinite(row.value) || row.value < 0) return null;
    if (row.asset.type === "stock") stocks += row.value;
    else etfs += row.value;
  }
  const sum = stocks + etfs;
  if (!Number.isFinite(sum) || sum <= 0) return null;
  // Both classes present: keep each segment at least 1% so neither rounds to a
  // zero-width segment (and a stray separator) or a misleading "0%" legend.
  const raw = Math.round((stocks / sum) * 100);
  const stockPercentage = stocks > 0 && etfs > 0 ? Math.min(99, Math.max(1, raw)) : raw;
  const segments: AllocationSegment[] = [];
  if (stocks > 0) segments.push({ category: "stock", percentage: stockPercentage });
  if (etfs > 0) segments.push({ category: "etf", percentage: 100 - stockPercentage });
  return segments.length > 0 ? segments : null;
}

export function investedView(
  state: PortfolioViewState,
  total: number | null,
  rows: readonly AllocationInput[],
  checkedAt: number | null,
  lastKnown?: LastKnownValuation,
): InvestedView {
  if (state === "loading") return { kind: "loading" };
  if (state === "disabled" || state === "unavailable" || state === "select") return { kind: state };
  // `$0.00` is reserved for a confirmed-absent portfolio. A missing associated
  // wallet means holdings could not be read, so the total is unavailable, not 0.
  if (state === "noWallet") return { kind: "unavailable" };
  if (state === "empty") return { kind: "empty", checkedAt };
  if (state === "stale") return { kind: "stale", checkedAt, ...(total === null ? {} : { total }), ...(lastKnown ? { lastKnown } : {}) };
  if (total === null || !Number.isFinite(total) || total < 0) return { kind: "partial", checkedAt };
  return { kind: "value", total, allocation: allocationSegments(rows, total), checkedAt, ...(lastKnown ? { lastKnown } : {}) };
}

export function positionsView(state: PortfolioViewState, rows: readonly PositionRow[]): PositionsView {
  if (state === "loading") return { kind: "loading" };
  if (state === "disabled" || state === "unavailable" || state === "select") return { kind: state };
  // A missing associated wallet is a distinct state from an empty but checked
  // portfolio; it keeps the existing "No Solana wallet associated" guidance.
  if (state === "noWallet") return { kind: "noWallet" };
  if (state !== "stale" && (state === "empty" || rows.length === 0)) return { kind: "empty" };
  return { kind: state === "stale" ? "stale" : "rows", rows: sortFinancialRows(rows, { key: "value", direction: "descending" }).slice(0, 5) };
}

/** Deterministic, neutral order over verified stock/ETF catalog assets. */
export function selectMarketAssets(assets: readonly Asset[], limit = 4): Asset[] {
  if (!Number.isInteger(limit) || limit <= 0) return [];
  return sortFinancialRows(
    assets
      .filter((asset) => asset.verification === "verified" && (asset.type === "stock" || asset.type === "etf"))
      .map((asset) => ({ asset })),
    { key: "asset", direction: "ascending" },
  )
    .slice(0, limit)
    .map((row) => row.asset);
}
