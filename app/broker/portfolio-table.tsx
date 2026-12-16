"use client";

import { useState } from "react";
import { getI18n } from "@/lib/i18n/index.mts";
import { exactQuantity } from "@/lib/portfolio/view.mts";
import { usePortfolio } from "./portfolio-query";
import FinancialTable from "@/components/ui/FinancialTable";
import FinancialText from "@/components/ui/FinancialText";
import Surface from "@/components/ui/Surface";
import Button from "@/components/ui/Button";
import IconButton from "@/components/ui/IconButton";
import StateMessage from "@/components/ui/StateMessage";
import Skeleton from "@/components/ui/Skeleton";
import Disclosure from "@/components/ui/Disclosure";
import Link from "next/link";
import AssetIdentity from "./asset-identity";
import ActivityTabs from "./activity-tabs";
import InvestmentHistory from "./investment-history";
import { sortFinancialRows, toggleSort, type SortKey, type SortState } from "./table-data.mts";
import { investedView } from "./home/home-view.mts";
import InvestedAssetsPanel from "./portfolio/invested-assets-panel";
import AllocationPanel from "./portfolio/allocation-panel";
import { useWalletPerformance } from "./performance-query";
import {
  createPortfolioColumns,
  parsePortfolioSort,
  portfolioAssetHref,
  portfolioSortOptions,
  portfolioSortValue,
  PortfolioUnavailable,
} from "./portfolio-columns";

export default function PortfolioTable() {
  const { t, currency, plural } = getI18n();
  const { query, state, mainnet, rows: portfolioRows, refresh, total, lastKnown, now } = usePortfolio();
  const [sort, setSort] = useState<SortState>({ key: "value", direction: "descending" });
  const checkedAt = query.data?.positionsFetchedAt ?? query.data?.fetchedAt ?? null;
  const invested = investedView(state, total, portfolioRows, checkedAt, lastKnown);
  const allocation = invested.kind === "value" ? invested.allocation : null;
  const positionsKnown = state === "holdings" || state === "stale" || state === "empty" ||
    query.data?.positionsStatus === "fresh" || query.data?.positionsStatus === "stale";
  const positionsStale = state === "stale" || query.data?.positionsStatus === "stale";
  const performance = useWalletPerformance(query.data?.positions ?? [], positionsKnown, now, positionsStale);
  const rows = portfolioRows.map(row => ({ ...row, performance: row.asset.mint ? performance.view?.tokens.get(row.asset.mint) : undefined,
    performanceStale: performance.stale }));
  const sortedRows = sortFinancialRows(rows, sort);
  const columns = createPortfolioColumns(query.data?.cluster);
  const detailColumns = columns.filter(({ key }) => key === "price" || key === "performance" || key === "explorer");
  const refreshAll = () => { refresh(); performance.refresh(); };

  return (
    <>
      <header className="portfolio-heading">
        <h1 className="portfolio-heading__title">{t("broker.nav.portfolio")}</h1>
        <IconButton
          icon="refresh"
          label={t("broker.catalog.refresh")}
          className="portfolio-refresh"
          aria-busy={query.isFetching}
          disabled={query.isFetching || state === "disabled"}
          onClick={refreshAll}
        />
      </header>

      {state === "loading" ? (
        <>
          <div className="portfolio-upper">
            <Surface as="section" padding="md" className="portfolio-panel portfolio-invested" aria-busy="true">
              <Skeleton width="min(220px, 70%)" height={40} radius="compact" label={t(mainnet ? "broker.portfolio.mainnetLoading" : "home.loading")} />
            </Surface>
          </div>
        </>
      ) : null}

      {state !== "loading" ? (
        <>
          <div className="portfolio-upper" data-has-allocation={allocation ? "true" : undefined}>
            <InvestedAssetsPanel mainnet={mainnet} view={invested} onRefresh={refreshAll}
              performance={positionsKnown ? performance.view : null}
              performanceStale={performance.stale}
              performanceUnavailable={performance.query.isError && performance.query.data === undefined &&
                (state === "holdings" || state === "stale" || state === "empty")} />
            {allocation ? <AllocationPanel segments={allocation} /> : null}
          </div>
        </>
      ) : null}

      <Surface as="section" padding="none" className="portfolio-panel portfolio-holdings">
        <ActivityTabs label={t("broker.nav.portfolio")} primaryLabel={t("history.holdingsTab")} history={<InvestmentHistory />} primary={<>
            {state === "holdings" && sortedRows.length > 0 && <div className="portfolio-panel__header">
              <span className="portfolio-holdings__count">{plural("broker.table.results", sortedRows.length)}</span>
            </div>}

            <div className="portfolio-holdings__body">
              {state === "loading" && <Skeleton width="100%" height={56} radius="compact" label={t("home.loading")} />}
              {state === "empty" ? (
                <div className="portfolio-empty">
                  <h3 className="portfolio-empty__title">{t("portfolio.empty.title")}</h3>
                  <p className="portfolio-empty__text">{t(mainnet ? "broker.portfolio.mainnetEmpty" : "portfolio.empty.description")}</p>
                  <Link className="ds-button ds-button--primary ds-button--md portfolio-empty__action" href="/discover">
                    {t("broker.discover.link")}
                  </Link>
                </div>
              ) : null}

              {state === "unavailable" ? (
                <StateMessage
                  kind="unavailable"
                  title={t("portfolio.unavailable.title")}
                  description={t(mainnet ? "broker.portfolio.mainnetUnavailable" : "portfolio.unavailable.description")}
                  action={
                    <Button variant="secondary" size="sm" onClick={refresh} loading={query.isFetching}>
                      {t("broker.retry")}
                    </Button>
                  }
                />
              ) : null}

              {state === "disabled" && <StateMessage kind="unavailable" title={t("broker.portfolio.readsDisabled")} />}

              {state === "noWallet" ? (
                <StateMessage
                  kind="unavailable"
                  title={t("portfolio.noWallet.title")}
                  description={t("broker.portfolio.noWalletDescription")}
                />
              ) : null}

              {state === "stale" || state === "holdings" ? (
                <>
                  {state === "stale" ? (
                    <p className="portfolio-stale" role="status">
                      <span>{t("portfolio.stale")}</span>
                    </p>
                  ) : null}

                  <div className="portfolio-desktop">
                    <FinancialTable
                      label={t("broker.table.portfolio")}
                      columns={columns}
                      rows={sortedRows}
                      rowKey={(row) => row.asset.id}
                      sort={sort}
                      onSort={(key) => setSort(toggleSort(sort, key as SortKey))}
                      className="portfolio-table"
                    />
                  </div>

                  <div className="portfolio-mobile">
                    <div className="portfolio-sort">
                      <label className="ds-visually-hidden" htmlFor="portfolio-sort">
                        {t("portfolio.sort.label")}
                      </label>
                      <select
                        id="portfolio-sort"
                        className="portfolio-sort__select"
                        value={portfolioSortValue(sort)}
                        onChange={(event) => setSort(parsePortfolioSort(event.target.value))}
                      >
                        {portfolioSortOptions.map((option) => (
                          <option key={option.value} value={option.value}>
                            {t(option.label)}
                          </option>
                        ))}
                      </select>
                    </div>
                    <ul className="portfolio-mobile-list" role="list">
                      {sortedRows.map((row) => (
                        <li key={row.asset.id}>
                          <Link className="portfolio-mobile-row" href={portfolioAssetHref(row.asset.id, query.data?.cluster)}>
                            <AssetIdentity asset={row.asset} />
                            <FinancialText variant="auxiliary" className="portfolio-mobile-quantity">
                              {exactQuantity(row.quantity)} {t("portfolio.units")}
                            </FinancialText>
                            <span className="portfolio-mobile-value">
                              {row.value == null ? (
                                <PortfolioUnavailable description={t("detail.valueUnavailable")} />
                              ) : (
                                <FinancialText>
                                  <span className="ds-visually-hidden">{t("broker.table.value")} </span>
                                  {currency(row.value)}
                                </FinancialText>
                              )}
                              {row.value != null && row.valuationLastKnown ? (
                                <span className="portfolio-mobile-last-known">{t("portfolio.valuation.lastKnown")}</span>
                              ) : null}
                            </span>
                          </Link>
                        </li>
                      ))}
                    </ul>
                    {sortedRows.length > 0 ? (
                      <Disclosure label={t("portfolio.holdings.details")} className="portfolio-mobile-details">
                        <ul className="portfolio-mobile-details__list" role="list">
                          {sortedRows.map((row) => (
                            <li key={row.asset.id}>
                              <strong>{row.asset.ticker}</strong>
                              <dl>
                                {detailColumns.map((column) => (
                                  <div key={column.key}>
                                    <dt>{column.header}</dt>
                                    <dd>{column.render(row)}</dd>
                                  </div>
                                ))}
                              </dl>
                            </li>
                          ))}
                        </ul>
                      </Disclosure>
                    ) : null}
                  </div>

                  <footer className="portfolio-holdings__footer">
                    <Disclosure label={t(mainnet ? "portfolio.disclosure.mainnetLabel" : "portfolio.disclosure.label")} className="portfolio-disclosure">
                      <p>{t(mainnet ? "broker.portfolio.mainnetScope" : "broker.portfolio.scope")}</p>
                      <p>{t(mainnet ? "broker.portfolio.mainnetValuation" : "broker.portfolio.valuation")}</p>
                    </Disclosure>
                  </footer>
                </>
              ) : null}
            </div>
        </>} />
      </Surface>
    </>
  );
}
