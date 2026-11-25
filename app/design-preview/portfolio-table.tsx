"use client";
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { getI18n } from "@/lib/i18n/index.mts";
import { portfolioOptions } from "@/lib/data/portfolio.mts";
import { estimatedTotal, estimatedValue, portfolioState } from "@/lib/portfolio/view.mts";
import FinancialTable from "./financial-table";
import { sortFinancialRows, type SortState } from "./table-data.mts";
import { useReferencePrices } from "./reference-prices";
import Icon from "./icons";

export default function PortfolioTable() {
  const { t, currency, date } = getI18n();
  const query = useQuery(portfolioOptions);
  const [sort, setSort] = useState<SortState>({ key: "value", direction: "descending" });
  const [now, setNow] = useState(0);
  useEffect(() => {
    const update = () => setNow(Date.now());
    update();
    const timer = setInterval(update, 1_000);
    window.addEventListener("focus", update);
    return () => { clearInterval(timer); window.removeEventListener("focus", update); };
  }, []);
  const state = portfolioState(query.data, query.isError, now);
  const positions = query.data?.positions ?? [];
  const prices = useReferencePrices(positions.map(position => position.asset));
  const rows = sortFinancialRows(positions.map(position => {
    const price = prices.get(position.asset.id) ?? null;
    return { asset: { ...position.asset, priceUsd: price, change: null }, quantity: position.uiAmount,
      value: state === "stale" ? null : estimatedValue(position, price) };
  }), sort);
  const total = estimatedTotal(rows.map(row => row.value ?? null));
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
        <section className="broker-balance" aria-label={t("broker.total")}><p>{t("broker.total")}</p><strong>{total === null ? t("broker.unavailable") : currency(total)}</strong><span className="broker-secondary">{t("broker.portfolio.estimated")}</span></section>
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
