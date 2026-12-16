import Link from "next/link";
import type { ReactNode } from "react";
import type { FinancialTableColumn } from "@/components/ui/FinancialTable";
import type { SortDirection } from "@/components/ui/SortableColumnHeader";
import { getI18n } from "@/lib/i18n/index.mts";
import AssetIdentity from "./asset-identity";
import FinancialChange from "./financial-change";
import Sparkline from "./sparkline";
import type { DemoAsset } from "./broker-data.mts";
import { marketCompact, marketPrice, researchHref } from "./market-presentation.mts";
import { defaultDiscoverMetrics, discoverColumnKeys, discoverSortKeyOrder, type DiscoverColumnKey, type DiscoverMetricKey } from "./discover-metrics.mts";
import type { DiscoverSortKey, DiscoverState } from "./table-data.mts";

export type DiscoverRow = { asset: DemoAsset };

/** Column order and geometry shared by the desktop table and mobile sort. */
export const discoverColumnSpecs = [
  { key: "asset", width: "auto", align: "left", sortable: true },
  { key: "type", width: "14%", align: "left", sortable: true },
  { key: "price", width: "8rem", align: "right", sortable: true },
  { key: "change", width: "7rem", align: "right", sortable: true },
  { key: "change7d", width: "7rem", align: "right", sortable: true },
  { key: "change30d", width: "7rem", align: "right", sortable: true },
  { key: "change1y", width: "7rem", align: "right", sortable: true },
  { key: "volume", width: "7rem", align: "right", sortable: true },
  { key: "cap", width: "7rem", align: "right", sortable: true },
  { key: "liquidity", width: "7rem", align: "right", sortable: true },
  { key: "sparkline", width: "9rem", align: "right", sortable: false },
] as const;

const sortLabelKeys: Record<DiscoverSortKey, { ascending: string; descending: string }> = {
  asset: { ascending: "discover.sort.assetAsc", descending: "discover.sort.assetDesc" },
  type: { ascending: "discover.sort.typeAsc", descending: "discover.sort.typeDesc" },
  market: { ascending: "discover.sort.marketAsc", descending: "discover.sort.marketDesc" },
  price: { ascending: "market.priceAsc", descending: "market.priceDesc" },
  change: { ascending: "market.changeAsc", descending: "market.changeDesc" },
  change7d: { ascending: "market.change7dAsc", descending: "market.change7dDesc" },
  change30d: { ascending: "market.change30dAsc", descending: "market.change30dDesc" },
  change1y: { ascending: "market.change1yAsc", descending: "market.change1yDesc" },
  volume: { ascending: "market.volumeAsc", descending: "market.volumeDesc" },
  cap: { ascending: "market.capAsc", descending: "market.capDesc" },
  liquidity: { ascending: "market.liquidityAsc", descending: "market.liquidityDesc" },
};

export function discoverSortOptions(t: ReturnType<typeof getI18n>["t"]) {
  return discoverSortKeyOrder.flatMap((key) =>
    (["ascending", "descending"] as const).map((direction) => ({
      value: `${key}:${direction}`,
      key,
      direction,
      label: t(sortLabelKeys[key][direction] as Parameters<typeof t>[0]),
    })),
  );
}

export function discoverAssetHref(id: string) {
  return researchHref(id);
}

export function discoverSortValue(sort: DiscoverState["sort"]) {
  return `${sort.key}:${sort.direction}`;
}

export function parseDiscoverSort(value: string): DiscoverState["sort"] {
  const [key, direction] = value.split(":");
  const match = discoverSortKeyOrder.find((item) => item === key);
  return match ? { key: match, direction: direction === "descending" ? "descending" : "ascending" } : { key: "asset", direction: "ascending" };
}

/** Muted em dash with a visually-hidden description; never a fabricated zero. */
export function DiscoverUnavailable({ description }: { description: string }) {
  return (
    <span className="discover-muted">
      <span aria-hidden="true">—</span>
      <span className="ds-visually-hidden">{description}</span>
    </span>
  );
}

/** Accessible price-scope context; aggregate references stay unlabelled visually. */
function PriceScopeNote({ scope }: { scope?: DemoAsset["priceScope"] }) {
  const { t } = getI18n();
  if (scope !== "aggregated_rwa") return null;
  return <span className="ds-visually-hidden">{t("market.priceScope.aggregate")}</span>;
}

function typeLabel(t: ReturnType<typeof getI18n>["t"], type: DemoAsset["type"]) {
  if (type === "stock") return t("broker.type.stock");
  if (type === "etf") return t("broker.type.etf");
  return t("market.unknown");
}

function sortLabel(t: ReturnType<typeof getI18n>["t"], name: string, direction: SortDirection) {
  const order =
    direction === "ascending" ? t("broker.table.ascending") : t("broker.table.descending");
  return `${t("broker.table.sort")} ${name}, ${order}`;
}

/** Period return for the row, or an unavailable marker. Zero stays a real value. */
function PeriodChange({ value, description }: { value: string | null | undefined; description: string }) {
  return value == null ? <DiscoverUnavailable description={description} /> : <FinancialChange value={value} />;
}

function metricValue(row: DiscoverRow, key: DiscoverMetricKey): string | null {
  const asset = row.asset;
  if (key === "change") return asset.change == null ? null : String(asset.change);
  if (key === "change7d") return asset.returns?.change7dPercent ?? null;
  if (key === "change30d") return asset.returns?.change30dPercent ?? null;
  if (key === "change1y") return asset.returns?.change1yPercent ?? null;
  if (key === "volume") return asset.volume24hUsd ?? null;
  if (key === "cap") return asset.marketCapUsd ?? null;
  return asset.liquidityUsd ?? null;
}

function isReturnMetric(metric: DiscoverMetricKey) {
  return metric === "change" || metric === "change7d" || metric === "change30d" || metric === "change1y";
}

function MetricCell({ row, metric }: { row: DiscoverRow; metric: DiscoverMetricKey }) {
  const { t } = getI18n();
  const value = metricValue(row, metric);
  if (isReturnMetric(metric)) return <PeriodChange value={value} description={t("market.periodUnavailable")} />;
  return value == null ? <DiscoverUnavailable description={t("broker.table.unavailable")} /> : <span className="discover-metric">{marketCompact(value)}</span>;
}

type DiscoverColumnContent = Pick<FinancialTableColumn<DiscoverRow>, "header" | "rowHeader" | "sortAriaLabel" | "render">;

/** Discover column definitions; formatting and navigation stay in this module. */
export function createDiscoverColumns(metrics: readonly DiscoverMetricKey[] = defaultDiscoverMetrics): FinancialTableColumn<DiscoverRow>[] {
  const { t } = getI18n();
  const content: Record<DiscoverColumnKey, DiscoverColumnContent> = {
    asset: {
      header: t("broker.table.asset"),
      rowHeader: true,
      sortAriaLabel: (direction) => sortLabel(t, t("broker.table.asset"), direction),
      render: (row) => (
        <Link href={discoverAssetHref(row.asset.id)}>
          <AssetIdentity asset={row.asset} />
        </Link>
      ),
    },
    type: {
      header: t("broker.table.type"),
      sortAriaLabel: (direction) => sortLabel(t, t("broker.table.type"), direction),
      render: (row) => <span className="discover-muted">{typeLabel(t, row.asset.type)}</span>,
    },
    price: {
      header: t("broker.table.price"),
      sortAriaLabel: (direction) => sortLabel(t, t("broker.table.price"), direction),
      render: (row) =>
        row.asset.priceUsd == null ? (
          <DiscoverUnavailable description={t("home.market.priceUnavailable")} />
        ) : (
          <span className="discover-price">{marketPrice(String(row.asset.priceUsd))}<small className="discover-price-meta"><FinancialChange value={row.asset.change} /></small><PriceScopeNote scope={row.asset.priceScope} /></span>
        ),
    },
    change: {
      header: t("broker.table.change"),
      sortAriaLabel: (direction) => sortLabel(t, t("broker.table.change"), direction),
      render: (row) => <MetricCell row={row} metric="change" />,
    },
    sparkline: {
      header: t("market.sparkline"),
      render: (row) => <Sparkline points={row.asset.sparkline7d} />,
    },
    change7d: {
      header: t("market.change7d"),
      sortAriaLabel: (direction) => sortLabel(t, t("market.change7d"), direction),
      render: (row) => <MetricCell row={row} metric="change7d" />,
    },
    change30d: {
      header: t("market.change30d"),
      sortAriaLabel: (direction) => sortLabel(t, t("market.change30d"), direction),
      render: (row) => <MetricCell row={row} metric="change30d" />,
    },
    change1y: {
      header: t("market.change1y"),
      sortAriaLabel: (direction) => sortLabel(t, t("market.change1y"), direction),
      render: (row) => <MetricCell row={row} metric="change1y" />,
    },
    volume: {
      header: t("market.volume"),
      sortAriaLabel: (direction) => sortLabel(t, t("market.volume"), direction),
      render: (row) => <MetricCell row={row} metric="volume" />,
    },
    cap: {
      header: t("market.cap"),
      sortAriaLabel: (direction) => sortLabel(t, t("market.cap"), direction),
      render: (row) => <MetricCell row={row} metric="cap" />,
    },
    liquidity: {
      header: t("market.liquidity"),
      sortAriaLabel: (direction) => sortLabel(t, t("market.liquidity"), direction),
      render: (row) => <MetricCell row={row} metric="liquidity" />,
    },
  };
  return discoverColumnKeys(metrics).map((key) => {
    const spec = discoverColumnSpecs.find((item) => item.key === key)!;
    return {
      ...content[key],
      key: spec.key,
      ...(spec.width === "auto" ? {} : { width: spec.width }),
      align: spec.align,
      sortable: spec.sortable,
    };
  });
}

/** Mobile secondary line: type and market joined by a middle dot when both exist. */
export function discoverMobileMeta(row: DiscoverRow): ReactNode {
  const { t } = getI18n();
  const type = typeLabel(t, row.asset.type);
  const market = row.asset.exchange || null;
  if (!type && !market) {
    // No visible metadata line and no reserved vertical space; keep the
    // unavailable description for assistive technology only.
    return <span className="ds-visually-hidden">{t("discover.typeUnavailable")}</span>;
  }
  return <span className="discover-mobile-meta">{[type, market].filter(Boolean).join(" · ")}</span>;
}

export function discoverMobilePrice(row: DiscoverRow): ReactNode {
  const { t } = getI18n();
  return row.asset.priceUsd == null ? (
    <DiscoverUnavailable description={t("home.market.priceUnavailable")} />
  ) : (
    <>
      {marketPrice(String(row.asset.priceUsd))}
      <small className="discover-price-meta"><FinancialChange value={row.asset.change} /></small>
      <PriceScopeNote scope={row.asset.priceScope} />
    </>
  );
}
