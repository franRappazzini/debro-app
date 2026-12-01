"use client";

import Link from "next/link";
import type { Catalog } from "@/lib/xstocks/catalog.mts";
import { getI18n } from "@/lib/i18n/index.mts";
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
import { pageSize, type DiscoverSortKey, type DiscoverState } from "./table-data.mts";
import { discoverRange, discoverViewState } from "./discover-view.mts";

export interface DiscoverPageResult {
  rows: readonly DiscoverRow[];
  total: number;
  pages: number;
  page: number;
}

export interface DiscoverPanelProps {
  catalog: Catalog;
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

const categories = [
  { value: "all", label: "broker.category.all" },
  { value: "stock", label: "broker.category.stocks" },
  { value: "etf", label: "broker.category.etfs" },
] as const;

function nextSort(sort: DiscoverState["sort"], key: string): DiscoverState["sort"] {
  const sortKey: DiscoverSortKey = key === "type" || key === "market" ? key : "asset";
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
  const { t, number, plural, date } = getI18n();
  const columns = createDiscoverColumns();

  function resetFilters() {
    onUpdate({ query: "", category: "all" });
    window.requestAnimationFrame(() => document.getElementById("discover-search")?.focus());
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
          <div className="discover-desktop">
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

          <div className="discover-mobile">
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
                {discoverSortOptions.map((option) => (
                  <option key={option.value} value={option.value}>
                    {t(option.label)}
                  </option>
                ))}
              </select>
            </div>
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
        <p>
          {t("broker.catalog.fresh")} · {t(`broker.catalog.${catalog.environment}`)}
        </p>
        {catalog.fetchedAt === null ? null : (
          <p>
            {t("discover.catalogChecked")}:{" "}
            <time dateTime={new Date(catalog.fetchedAt).toISOString()}>
              {date(new Date(catalog.fetchedAt), { dateStyle: "short", timeStyle: "short" })}
            </time>{" "}
            — {t("discover.catalogCheckNote")}
          </p>
        )}
        <p>{t("discover.priceNote")}</p>
        <p>{t("discover.marketNote")}</p>
      </Disclosure>
    </Surface>
  );
}
