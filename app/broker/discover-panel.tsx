"use client";

import Button from "@/components/ui/Button";
import CompactControl, { CompactControlGroup } from "@/components/ui/CompactControl";
import Disclosure from "@/components/ui/Disclosure";
import FinancialTable from "@/components/ui/FinancialTable";
import Icon from "@/components/ui/Icon";
import IconButton from "@/components/ui/IconButton";
import Input from "@/components/ui/Input";
import Pagination from "@/components/ui/Pagination";
import StateMessage from "@/components/ui/StateMessage";
import Surface from "@/components/ui/Surface";
import { getI18n } from "@/lib/i18n/index.mts";
import Link from "next/link";
import AssetIdentity from "./asset-identity";
import {
  createDiscoverColumns,
  discoverAssetHref,
  discoverMobileMeta,
  discoverMobilePrice,
  discoverSortOptions,
  discoverSortValue,
  parseDiscoverSort,
  type DiscoverRow,
} from "./discover-columns";
import { discoverMetricKeys, parseDiscoverMetrics, type DiscoverMetricKey } from "./discover-metrics.mts";
import { discoverTableSortKeys, pageSize, type DiscoverSortKey, type DiscoverState } from "./table-data.mts";
import { discoverRange, discoverViewState } from "./discover-view.mts";

export interface DiscoverPageResult {
  rows: readonly DiscoverRow[];
  total: number;
  pages: number;
  page: number;
}

export interface DiscoverPanelProps {
  catalog: { assets: readonly AssetIdentityValue[] };
  status: "fresh" | "stale" | "error";
  state: DiscoverState;
  result: DiscoverPageResult;
  /** Page rows with the resolved indicative price attached. */
  rows: readonly DiscoverRow[];
  refreshing: boolean;
  onUpdate: (patch: Partial<DiscoverState>) => void;
  onRefresh: () => void;
  onNavigate: (id: string) => void;
}

type AssetIdentityValue = Parameters<typeof AssetIdentity>[0]["asset"];

const metricLabelKeys = {
  change: "broker.table.change",
  change7d: "market.change7d",
  change30d: "market.change30d",
  change1y: "market.change1y",
  volume: "market.volume",
  cap: "market.cap",
  liquidity: "market.liquidity",
} as const satisfies Record<DiscoverMetricKey, string>;

function metricLabel(metric: DiscoverMetricKey): Parameters<ReturnType<typeof getI18n>["t"]>[0] {
  return metricLabelKeys[metric] as Parameters<ReturnType<typeof getI18n>["t"]>[0];
}

const categories = [
  { value: "all", label: "broker.category.all" },
  { value: "stock", label: "broker.category.stocks" },
  { value: "etf", label: "broker.category.etfs" },
] as const;

function nextSort(sort: DiscoverState["sort"], key: string): DiscoverState["sort"] {
  const sortKey: DiscoverSortKey = discoverTableSortKeys.includes(key as DiscoverSortKey) ? key as DiscoverSortKey : "asset";
  const descending = sort.key === sortKey && sort.direction === "ascending";
  return { key: sortKey, direction: descending ? "descending" : "ascending" };
}

/** Discover presentation: toolbar, table, pagination and market-data disclosure. */
export default function DiscoverPanel({
  catalog,
  status,
  state,
  result,
  rows,
  refreshing,
  onUpdate,
  onRefresh,
  onNavigate,
}: DiscoverPanelProps) {
  const { t, number, plural } = getI18n();
  const metrics = parseDiscoverMetrics(state.metrics);
  const columns = createDiscoverColumns(metrics);
  const sortOptions = discoverSortOptions(t);

  function resetFilters() {
    onUpdate({ query: "", category: "all" });
    window.requestAnimationFrame(() => document.getElementById("discover-search")?.focus());
  }

  function toggleMetric(metric: DiscoverMetricKey) {
    const selected = discoverMetricKeys.filter((key) => metrics.includes(key));
    const next = metrics.includes(metric) ? selected.filter((key) => key !== metric) : [...selected, metric];
    // An empty selection keeps only the fixed columns.
    onUpdate({ metrics: next.join(",") });
  }

  const view = discoverViewState({
    status,
    catalogAssets: catalog.assets.length,
    total: result.total,
  });
  const failed = view === "unavailable";
  const catalogEmpty = view === "catalog-empty";
  const filteredEmpty = view === "filtered-empty";
  const showTable = view === "rows";
  const range = discoverRange(result.page, pageSize, rows.length);
  const singlePage = result.pages <= 1;

  return (
    <Surface as="section" padding="md" className="discover-panel">
      <div className="discover-toolbar">
        <CompactControlGroup label={t("broker.category.label")} className="discover-toolbar__filters">
          {categories.map((category) => (
            <CompactControl
              key={category.value}
              selected={state.category === category.value}
              onClick={() => onUpdate({ category: category.value })}
            >
              {t(category.label)}
            </CompactControl>
          ))}
        </CompactControlGroup>

        <div className="discover-toolbar__controls">
          <Input
            id="discover-search"
            label={t("discover.search.label")}
            variant="filled"
            type="search"
            autoComplete="off"
            placeholder={t("discover.search.placeholder")}
            value={state.query}
            onChange={(event) => onUpdate({ query: event.target.value })}
            leading={<Icon name="search" />}
            containerClassName="discover-search"
          />
          <IconButton
            icon="refresh"
            label={t("discover.refresh")}
            className="discover-refresh"
            aria-busy={refreshing}
            disabled={refreshing}
            onClick={onRefresh}
          />
        </div>
      </div>

      {status === "stale" ? (
        <p className="discover-stale" role="status">
          <Icon name="clock" />
          <span>{t("discover.stale")}</span>
        </p>
      ) : null}

      {failed ? (
        <StateMessage
          kind="unavailable"
          title={t("discover.unavailable.title")}
          description={t("discover.unavailable.description")}
          action={
            <Button variant="secondary" size="sm" onClick={onRefresh} loading={refreshing}>
              {t("discover.unavailable.retry")}
            </Button>
          }
        />
      ) : null}

      {catalogEmpty ? (
        <StateMessage kind="empty" title={t("discover.catalogEmpty.title")} />
      ) : null}

      {filteredEmpty ? (
        <StateMessage
          kind="empty"
          title={t("discover.empty.title")}
          description={t("discover.empty.description")}
          action={
            <Button variant="secondary" size="sm" onClick={resetFilters}>
              {t("discover.empty.reset")}
            </Button>
          }
        />
      ) : null}

      {showTable ? (
        <>
          <div className="discover-sort">
            <label className="ds-visually-hidden" htmlFor="discover-sort">
              {t("discover.sort.label")}
            </label>
            <select
              id="discover-sort"
              className="discover-sort__select"
              value={discoverSortValue(state.sort)}
              onChange={(event) => onUpdate({ sort: parseDiscoverSort(event.target.value) })}
            >
              {sortOptions.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>

          <div
            className="discover-desktop"
            role="region"
            aria-label={t("discover.table.region")}
            tabIndex={0}
          >
            {/* Allow 12rem for Asset and 17rem for Price and Trend after Type takes its 14%. */}
            <div style={{ minWidth: `calc((29rem + ${metrics.length} * 7rem) / 0.86)` }}>
              <FinancialTable
                label={t("discover.table.caption")}
                columns={columns}
                rows={rows}
                rowKey={(row) => row.asset.id}
                sort={state.sort}
                onSort={(key) => onUpdate({ sort: nextSort(state.sort, key) })}
                onRowActivate={(row) => onNavigate(row.asset.id)}
                className="discover-table"
              />
            </div>
          </div>

          <div className="discover-mobile">
            <ul className="discover-mobile-list">
              {rows.map((row) => (
                <li key={row.asset.id}>
                  <Link className="discover-mobile-row" href={discoverAssetHref(row.asset.id)}>
                    <span className="discover-mobile-main">
                      <AssetIdentity asset={row.asset} />
                      {discoverMobileMeta(row)}
                    </span>
                    <span className="discover-mobile-price">{discoverMobilePrice(row)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </div>

          <Disclosure label={t("market.moreMetrics")} className="discover-metrics">
            <div className="discover-metrics__options" role="group" aria-label={t("market.columns")}>
              {discoverMetricKeys.map((metric) => (
                <CompactControl
                  key={metric}
                  selected={metrics.includes(metric)}
                  onClick={() => toggleMetric(metric)}
                >
                  {t(metricLabel(metric))}
                </CompactControl>
              ))}
            </div>
          </Disclosure>

          <footer className="discover-footer">
            <Pagination
              summary={
                singlePage ? (
                  plural("broker.table.results", result.total)
                ) : (
                  <>
                    {number(range.start)}–{number(range.end)} {t("discover.rangeOf")}{" "}
                    {plural("broker.table.results", result.total)}
                  </>
                )
              }
              status={
                <>
                  <span className="ds-visually-hidden">{t("broker.table.page")} </span>
                  {number(result.page)} / {number(result.pages)}
                </>
              }
              previousLabel={t("discover.previous")}
              nextLabel={t("discover.next")}
              canPrevious={result.page > 1}
              canNext={result.page < result.pages}
              onPrevious={() => onUpdate({ page: result.page - 1 })}
              onNext={() => onUpdate({ page: result.page + 1 })}
              showControls={!singlePage}
            />
          </footer>
        </>
      ) : null}

      <Disclosure label={t("discover.disclosure.label")} className="discover-disclosure">
        <p>{t("market.note")}</p>
        <p>{t("market.periodSourceNote")}</p>
        <a className="discover-muted" href="https://www.coingecko.com/" target="_blank" rel="noopener noreferrer">{t("market.source")}</a>
      </Disclosure>
    </Surface>
  );
}
