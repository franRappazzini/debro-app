import Link from "next/link";
import type { ReactNode } from "react";
import type { FinancialTableColumn } from "@/components/ui/FinancialTable";
import type { SortDirection } from "@/components/ui/SortableColumnHeader";
import { getI18n } from "@/lib/i18n/index.mts";
import AssetIdentity from "./asset-identity";
import FinancialChange from "./financial-change";
import type { DemoAsset } from "./broker-data.mts";
import { marketPrice, researchHref } from "./market-presentation.mts";
import type { DiscoverState } from "./table-data.mts";

export type DiscoverRow = { asset: DemoAsset };

/** Column order and geometry shared by the desktop table and mobile sort. */
export const discoverColumnSpecs = [
  { key: "asset", width: "46%", align: "left", sortable: true },
  { key: "type", width: "16%", align: "left", sortable: true },
  { key: "market", width: "22%", align: "left", sortable: true },
  { key: "price", width: "16%", align: "right", sortable: true },
] as const;

export const discoverSortOptions = [
  { value: "asset:ascending", key: "asset", direction: "ascending", label: "discover.sort.assetAsc" },
  { value: "asset:descending", key: "asset", direction: "descending", label: "discover.sort.assetDesc" },
  { value: "type:ascending", key: "type", direction: "ascending", label: "discover.sort.typeAsc" },
  { value: "type:descending", key: "type", direction: "descending", label: "discover.sort.typeDesc" },
  { value: "market:ascending", key: "market", direction: "ascending", label: "discover.sort.marketAsc" },
  { value: "market:descending", key: "market", direction: "descending", label: "discover.sort.marketDesc" },
  { value: "price:ascending", key: "price", direction: "ascending", label: "market.priceAsc" },
  { value: "price:descending", key: "price", direction: "descending", label: "market.priceDesc" },
] as const;

export function discoverAssetHref(id: string) {
  return researchHref(id);
}

export function discoverSortValue(sort: DiscoverState["sort"]) {
  return `${sort.key}:${sort.direction}`;
}

export function parseDiscoverSort(value: string): DiscoverState["sort"] {
  const option = discoverSortOptions.find((item) => item.value === value);
  return option ? { key: option.key, direction: option.direction } : { key: "asset", direction: "ascending" };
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

type DiscoverColumnKey = (typeof discoverColumnSpecs)[number]["key"];
type DiscoverColumnContent = Pick<
  FinancialTableColumn<DiscoverRow>,
  "header" | "rowHeader" | "sortAriaLabel" | "render"
>;

/** Discover column definitions; formatting and navigation stay in this module. */
export function createDiscoverColumns(): FinancialTableColumn<DiscoverRow>[] {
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
      render: (row) => {
        const label = typeLabel(t, row.asset.type);
        return label === null ? (
          <DiscoverUnavailable description={t("discover.typeUnavailable")} />
        ) : (
          <span className="discover-muted">{label}</span>
        );
      },
    },
    market: {
      header: t("broker.table.market"),
      sortAriaLabel: (direction) => sortLabel(t, t("broker.table.market"), direction),
      render: (row) =>
        row.asset.exchange ? (
          <span className="discover-muted">{row.asset.exchange}</span>
        ) : (
          <DiscoverUnavailable description={t("discover.marketUnavailable")} />
        ),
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
  };
  return discoverColumnSpecs.map((spec) => ({
    ...content[spec.key],
    key: spec.key,
    width: spec.width,
    align: spec.align,
    sortable: spec.sortable,
  }));
}

/** Mobile secondary line: type and market joined by a middle dot when both exist. */
export function discoverMobileMeta(row: DiscoverRow): ReactNode {
  const { t } = getI18n();
  const type = typeLabel(t, row.asset.type);
  const market = row.asset.exchange || null;
  if (!type && !market) {
    // No visible metadata line and no reserved vertical space; keep the
    // unavailable description for assistive technology only.
    return <span className="ds-visually-hidden">{t("discover.typeMarketUnavailable")}</span>;
  }
  return <span className="discover-mobile-meta">{[type, market].filter(Boolean).join(" · ")}</span>;
}

export function discoverMobilePrice(row: DiscoverRow): ReactNode {
  const { t } = getI18n();
  return row.asset.priceUsd == null ? (
    <DiscoverUnavailable description={t("home.market.priceUnavailable")} />
  ) : (
    <>{marketPrice(String(row.asset.priceUsd))}<small className="discover-price-meta"><FinancialChange value={row.asset.change} /></small><PriceScopeNote scope={row.asset.priceScope} /></>
  );
}
