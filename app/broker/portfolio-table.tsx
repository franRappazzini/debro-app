"use client";

import { useState } from "react";
import { getI18n } from "@/lib/i18n/index.mts";
import { usePortfolio } from "./portfolio-query";
import FinancialTable from "@/components/ui/FinancialTable";
import Surface from "@/components/ui/Surface";
import Button from "@/components/ui/Button";
import IconButton from "@/components/ui/IconButton";
import StateMessage from "@/components/ui/StateMessage";
import Skeleton from "@/components/ui/Skeleton";
import Disclosure from "@/components/ui/Disclosure";
import Link from "next/link";
import AssetIdentity from "./asset-identity";
import TokenAccountLinks from "./token-account-links";
import { sortFinancialRows, toggleSort, type SortKey, type SortState } from "./table-data.mts";
import { investedView } from "./home/home-view.mts";
import InvestedAssetsPanel from "./portfolio/invested-assets-panel";
import AllocationPanel from "./portfolio/allocation-panel";
import {
  createPortfolioColumns,
  parsePortfolioSort,
  portfolioAssetHref,
  portfolioMobileMeta,
  portfolioSortOptions,
  portfolioSortValue,
} from "./portfolio-columns";

export default function PortfolioTable() {
  const { t, currency, plural } = getI18n();
  const { query, state, mainnet, rows: portfolioRows, refresh, total } = usePortfolio();
  const [sort, setSort] = useState<SortState>({ key: "value", direction: "descending" });
  const checkedAt = query.data?.positionsFetchedAt ?? query.data?.fetchedAt ?? null;
  const invested = investedView(state, total, portfolioRows, checkedAt);
  const allocation = invested.kind === "value" ? invested.allocation : null;
  const sortedRows = sortFinancialRows(portfolioRows, sort);
  const columns = createPortfolioColumns(query.data?.cluster);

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
          onClick={refresh}
        />
      </header>

      {state === "loading" ? (
        <>
          <div className="portfolio-upper">
            <Surface as="section" padding="md" className="portfolio-panel portfolio-invested" aria-busy="true">
              <Skeleton width="min(220px, 70%)" height={40} radius="compact" label={t(mainnet ? "broker.portfolio.mainnetLoading" : "home.loading")} />
            </Surface>
          </div>
          <Surface as="section" padding="none" className="portfolio-panel portfolio-holdings" aria-busy="true">
            <div className="portfolio-panel__header">
              <h2 className="portfolio-panel__title">{t("portfolio.holdings.title")}</h2>
            </div>
            <div className="portfolio-holdings__body">
              <Skeleton width="100%" height={56} radius="compact" />
              <Skeleton width="100%" height={56} radius="compact" />
            </div>
          </Surface>
        </>
      ) : null}

      {state !== "loading" ? (
        <>
          <div className="portfolio-upper" data-has-allocation={allocation ? "true" : undefined}>
            <InvestedAssetsPanel mainnet={mainnet} view={invested} />
            {allocation ? <AllocationPanel segments={allocation} /> : null}
          </div>

          <Surface as="section" padding="none" className="portfolio-panel portfolio-holdings" aria-labelledby="portfolio-holdings-title">
            <div className="portfolio-panel__header">
              <h2 id="portfolio-holdings-title" className="portfolio-panel__title">
                {t("portfolio.holdings.title")}
              </h2>
              {state === "holdings" ? (
                sortedRows.length > 0 ? (
                  <span className="portfolio-holdings__count">{plural("broker.table.results", sortedRows.length)}</span>
                ) : null
              ) : null}
            </div>

            <div className="portfolio-holdings__body">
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
                    <ul className="portfolio-mobile-list">
                      {sortedRows.map((row) => (
                        <li key={row.asset.id} className="portfolio-mobile-item">
                          <Link className="portfolio-mobile-row" href={portfolioAssetHref(row.asset.id, query.data?.cluster)}>
                            <span className="portfolio-mobile-main">
                              <AssetIdentity asset={row.asset} />
                              {portfolioMobileMeta(row)}
                            </span>
                            <span className="portfolio-mobile-value">
                              {row.value == null ? (
                                <span className="portfolio-muted">
                                  <span aria-hidden="true">—</span>
                                  <span className="ds-visually-hidden">{t("broker.unavailable")}</span>
                                </span>
                              ) : (
                                currency(row.value)
                              )}
                            </span>
                          </Link>
                          <span className="portfolio-mobile-explorer">
                            <TokenAccountLinks accounts={row.tokenAccounts} cluster={row.network} />
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>

                  <footer className="portfolio-holdings__footer">
                    <Disclosure label={t("portfolio.disclosure.label")} className="portfolio-disclosure">
                      <p>{t(mainnet ? "broker.portfolio.mainnetScope" : "broker.portfolio.scope")}</p>
                      <p>{t(mainnet ? "broker.portfolio.mainnetValuation" : "broker.portfolio.valuation")}</p>
                    </Disclosure>
                  </footer>
                </>
              ) : null}
            </div>
          </Surface>
        </>
      ) : null}
    </>
  );
}
