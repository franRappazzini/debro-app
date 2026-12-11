import Link from "next/link";
import type { ReactNode } from "react";
import type { FinancialTableColumn } from "@/components/ui/FinancialTable";
import type { SortDirection } from "@/components/ui/SortableColumnHeader";
import { getI18n } from "@/lib/i18n/index.mts";
import AssetIdentity from "./asset-identity";
import { exactQuantity, type MarketChange } from "@/lib/portfolio/view.mts";
import type { TokenPerformance } from "@/lib/portfolio/performance.mts";
import type { ExplorerAccount } from "@/lib/portfolio/explorer.mts";
import type { Asset } from "@/lib/xstocks/catalog.mts";
import type { SortKey, SortState } from "./table-data.mts";
import TokenAccountLinks from "./token-account-links";
import MarketChangeValue from "./market-change";
import { AverageBuyValue, PerformanceReasonHint, PerformanceValue } from "./performance-value";

export type PortfolioRow = { asset: Asset; quantity: string; value: number | null; network: "mainnet" | "devnet"; tokenAccounts: ExplorerAccount[]; change: MarketChange | null; performance?: TokenPerformance; performanceStale?: boolean; valuationLastKnown?: boolean };

export const portfolioColumnSpecs = [
  { key: "asset", width: "35%", align: "left", sortable: true },
  { key: "quantity", width: "16%", align: "right", sortable: true },
  { key: "price", width: "18%", align: "right", sortable: true },
  { key: "value", width: "20%", align: "right", sortable: true },
  { key: "performance", width: "15%", align: "right", sortable: false },
  { key: "explorer", width: "11%", align: "right", sortable: false },
] as const;

type PortfolioColumnKey = (typeof portfolioColumnSpecs)[number]["key"];
// Mainnet adds the P&L column; Devnet keeps its existing geometry.
const mainnetWidths: Record<PortfolioColumnKey, string> = {
  asset: "31%", quantity: "13%", price: "16%", value: "17%", performance: "15%", explorer: "8%",
};
export function portfolioColumnSpecsFor(network?: "mainnet" | "devnet") {
  const specs = network === "mainnet" ? portfolioColumnSpecs : portfolioColumnSpecs.filter(spec => spec.key !== "performance");
  return specs.map(spec => ({ ...spec, width: network === "mainnet" ? mainnetWidths[spec.key] : spec.width }));
}

export const portfolioSortOptions = [
  { value: "asset:ascending", key: "asset", direction: "ascending", label: "portfolio.sort.assetAsc" },
  { value: "asset:descending", key: "asset", direction: "descending", label: "portfolio.sort.assetDesc" },
  { value: "quantity:ascending", key: "quantity", direction: "ascending", label: "portfolio.sort.quantityAsc" },
  { value: "quantity:descending", key: "quantity", direction: "descending", label: "portfolio.sort.quantityDesc" },
  { value: "price:ascending", key: "price", direction: "ascending", label: "portfolio.sort.priceAsc" },
  { value: "price:descending", key: "price", direction: "descending", label: "portfolio.sort.priceDesc" },
  { value: "value:ascending", key: "value", direction: "ascending", label: "portfolio.sort.valueAsc" },
  { value: "value:descending", key: "value", direction: "descending", label: "portfolio.sort.valueDesc" },
] as const;

export function portfolioAssetHref(id: string, network?: "mainnet" | "devnet") {
  return `/assets/${id}${network === "mainnet" ? "?network=mainnet" : ""}`;
}

export function portfolioSortValue(sort: SortState) {
  return `${sort.key}:${sort.direction}`;
}

export function parsePortfolioSort(value: string): SortState {
  const option = portfolioSortOptions.find((item) => item.value === value);
  return option ? { key: option.key as SortKey, direction: option.direction } : { key: "value", direction: "descending" };
}

export function PortfolioUnavailable({ description }: { description: string }) {
  return (
    <span className="portfolio-muted">
      <span aria-hidden="true">—</span>
      <span className="ds-visually-hidden">{description}</span>
    </span>
  );
}

function sortLabel(t: ReturnType<typeof getI18n>["t"], name: string, direction: SortDirection) {
  const order = direction === "ascending" ? t("broker.table.ascending") : t("broker.table.descending");
  return `${t("broker.table.sort")} ${name}, ${order}`;
}

type PortfolioColumnContent = Pick<FinancialTableColumn<PortfolioRow>, "header" | "rowHeader" | "sortAriaLabel" | "render">;

function performanceReasons(performance: TokenPerformance | undefined) {
  if (!performance) return [];
  const { t } = getI18n();
  return [
    ...(performance.unrealizedReason ? [{ label: t("portfolio.performance.unrealized"), reason: performance.unrealizedReason }] : []),
    ...(performance.averageBuyPriceUsd === null && performance.averageBuyReason
      ? [{ label: t("portfolio.performance.averageBuy"), reason: performance.averageBuyReason }] : []),
  ];
}

export function createPortfolioColumns(network?: "mainnet" | "devnet"): FinancialTableColumn<PortfolioRow>[] {
  const { t, currency } = getI18n();
  const content: Record<PortfolioColumnKey, PortfolioColumnContent> = {
    asset: {
      header: t("broker.table.asset"),
      rowHeader: true,
      sortAriaLabel: (direction) => sortLabel(t, t("broker.table.asset"), direction),
      render: (row) => (
        <Link href={portfolioAssetHref(row.asset.id, network)}>
          <AssetIdentity asset={row.asset} />
        </Link>
      ),
    },
    quantity: {
      header: t("broker.table.quantity"),
      sortAriaLabel: (direction) => sortLabel(t, t("broker.table.quantity"), direction),
      render: (row) =>
        row.quantity == null ? (
          <PortfolioUnavailable description={t("broker.unavailable")} />
        ) : (
          <span className="portfolio-numeric">{exactQuantity(row.quantity)}</span>
        ),
    },
    price: {
      header: t("broker.table.price"),
      sortAriaLabel: (direction) => sortLabel(t, t("broker.table.price"), direction),
      render: (row) =>
        row.asset.priceUsd == null ? (
          <PortfolioUnavailable description={t("home.market.priceUnavailable")} />
        ) : (
          <span className="portfolio-price">
            <span className="portfolio-numeric">{currency(row.asset.priceUsd)}</span>
            {row.valuationLastKnown ? <span className="ds-visually-hidden"> {t("home.invested.lastKnown")}</span> : null}
            {network === "mainnet" ? <MarketChangeValue change={row.change} className="portfolio-price__change" /> : null}
          </span>
        ),
    },
    value: {
      header: t("broker.table.value"),
      sortAriaLabel: (direction) => sortLabel(t, t("broker.table.value"), direction),
      render: (row) =>
        row.value == null ? (
          <PortfolioUnavailable description={t("broker.unavailable")} />
        ) : (
          <span className="portfolio-value">
            {currency(row.value)}
            {row.valuationLastKnown ? <span className="ds-visually-hidden"> {t("home.invested.lastKnown")}</span> : null}
          </span>
        ),
    },
    performance: {
      header: t("portfolio.performance.column"),
      render: (row) => {
        const performance = row.performance;
        return (
          <div className="portfolio-performance">
            <PerformanceValue value={performance?.unrealizedPnlUsd ?? null} label={t("portfolio.performance.unrealized")} />
            {performance?.averageBuyPriceUsd == null ? null : (
              <span className="portfolio-performance__basis">
                {t("portfolio.performance.averageBuyShort")} <AverageBuyValue value={performance.averageBuyPriceUsd} labelled={false} />
              </span>
            )}
            <PerformanceReasonHint reasons={performanceReasons(performance)} />
            {row.performance && row.performanceStale ? <span className="portfolio-performance__stale">{t("portfolio.performance.stale")}</span> : null}
          </div>
        );
      },
    },
    explorer: {
      header: t("portfolio.explorer"),
      render: (row) => <TokenAccountLinks accounts={row.tokenAccounts} cluster={row.network} />,
    },
  };
  return portfolioColumnSpecsFor(network).map((spec) => ({
    ...content[spec.key],
    key: spec.key,
    width: spec.width,
    align: spec.align as "left" | "right",
    sortable: spec.sortable,
  }));
}

export function portfolioMobileMeta(row: PortfolioRow): ReactNode {
  const { t, currency } = getI18n();
  return (
    <span className="portfolio-mobile-meta">
      {exactQuantity(row.quantity)} {t("portfolio.units")} ·{" "}
      {row.asset.priceUsd == null ? (
        <span className="portfolio-muted">
          <span aria-hidden="true">—</span>
          <span className="ds-visually-hidden">{t("home.market.priceUnavailable")}</span>
        </span>
      ) : (
        <span className="portfolio-mobile-price">
          <span>{currency(row.asset.priceUsd)}/unit</span>
          {row.valuationLastKnown ? <span className="ds-visually-hidden"> {t("home.invested.lastKnown")}</span> : null}
          {row.network === "mainnet" ? <MarketChangeValue change={row.change} className="portfolio-mobile-change" /> : null}
        </span>
      )}
      {row.performance ? (
        <>
          {" · "}
          <span className="portfolio-mobile-performance">
            <PerformanceValue value={row.performance.unrealizedPnlUsd} label={t("portfolio.performance.unrealized")} />
            {row.performance.averageBuyPriceUsd === null ? null : (
              <> · {t("portfolio.performance.averageBuy")} <AverageBuyValue value={row.performance.averageBuyPriceUsd} labelled={false} /></>
            )}
          </span>
          {row.performanceStale ? <> · {t("portfolio.performance.stale")}</> : null}
        </>
      ) : null}
    </span>
  );
}

/** Row-level reasons stay outside the mobile row link, which must remain one navigation target. */
export function portfolioMobileReasons(row: PortfolioRow): ReactNode {
  const reasons = performanceReasons(row.performance);
  if (reasons.length === 0) return null;
  return <div className="portfolio-mobile-reasons"><PerformanceReasonHint reasons={reasons} /></div>;
}
