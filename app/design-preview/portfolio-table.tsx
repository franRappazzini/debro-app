"use client";
import { useState } from "react";
import { getI18n } from "@/lib/i18n/index.mts";
import { usePortfolio } from "./portfolio-query";
import FinancialTable from "./financial-table";
import { sortFinancialRows, type SortState } from "./table-data.mts";
import HoldingsValue from "./holdings-value";
import Icon from "./icons";

export default function PortfolioTable() {
  const { t, date } = getI18n();
  const { query, state, rows: portfolioRows, total } = usePortfolio();
  const [sort, setSort] = useState<SortState>({ key: "value", direction: "descending" });
  const rows = sortFinancialRows(portfolioRows, sort);
  return <>
    <div className="broker-catalogStatus">
      <p className="broker-secondary" role="status">{t(`broker.portfolio.${state}`)}
        {query.data && <> · {t("broker.catalog.checked")}: {date(new Date(query.data.fetchedAt), { dateStyle: "short", timeStyle: "short" })}</>}
      </p>
      <button className="broker-refresh" disabled={query.isFetching} aria-busy={query.isFetching} onClick={() => { void query.refetch(); }}><Icon name="refresh" /><span>{t("broker.catalog.refresh")}</span></button>
    </div>
    {state === "loading" && <div className="broker-noResults" role="status" aria-busy="true">{t("broker.portfolio.loading")}</div>}
    {query.data && <>
      {rows.length > 0 ? <>
        <HoldingsValue total={total} />
        <FinancialTable rows={rows} mode="portfolio" sort={sort} onSort={setSort} />
        <p className="broker-secondary broker-portfolioNote">{t("broker.portfolio.valuation")}</p>
      </> : <section className="broker-portfolioEmpty">
        <Icon name="portfolio" /><h2>{t(query.data.walletCount ? "broker.portfolio.emptyTitle" : "broker.portfolio.noWalletTitle")}</h2>
        <p className="broker-secondary">{t(query.data.walletCount ? "broker.portfolio.emptyDescription" : "broker.portfolio.noWalletDescription")}</p>
      </section>}
    </>}
    <p className="broker-secondary broker-portfolioNote">{t("broker.portfolio.scope")}</p>
  </>;
}
