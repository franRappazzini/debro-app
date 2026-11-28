"use client";
import { useRef } from "react";
import { useSearchParams } from "next/navigation";
import { getI18n } from "@/lib/i18n/index.mts";
import Icon from "./icons";
import type { Catalog } from "@/lib/xstocks/catalog.mts";
import CatalogStatus, { useSnapshotStatus } from "./catalog-status";
import { usePriceViews, priceViewNote } from "./reference-prices";
import { ContentSkeleton } from "./page-skeleton";
import FinancialTable from "./financial-table";
import { discoverQuery, readDiscoverState, selectDiscoverPage, type DiscoverState } from "./table-data.mts";
export default function DiscoverExplorer({ catalog, loading }: { catalog: Catalog; loading: boolean }) {
  const { t, number, plural } = getI18n();
  const params = useSearchParams();
  const state = readDiscoverState(params);
  const status = useSnapshotStatus(catalog);
  const base = selectDiscoverPage(state, status === "error" ? [] : catalog.assets);
  const views = usePriceViews(catalog.assets.filter(asset => base.rows.some(row => row.asset.id === asset.id)));
  const prices = new Map([...views].map(([id, view]) => [id, view.priceUsd] as const));
  const result = selectDiscoverPage(state, status === "error" ? [] : catalog.assets.map(asset => ({ ...asset, priceUsd: prices.get(asset.id) ?? null })));
  const rows = result.rows.map(row => ({ ...row, priceNote: priceViewNote(views.get(row.asset.id)) }));
  const input = useRef<HTMLInputElement>(null);
  function update(patch: Partial<DiscoverState>) {
    // Native history updates integrate with Next's router without a data request.
    const query = discoverQuery({ ...state, page: 1, ...patch });
    window.history.replaceState(null, "", `${location.pathname}${query ? `?${query}` : ""}`);
  }
  if (loading) return <>
    <FinancialTable rows={[]} mode="discover" sort={state.sort} onSort={sort => update({ sort })} />
    <ContentSkeleton kind="discover" heading={false} />
  </>;
  return <section aria-label={t("broker.nav.discover")}>
    <CatalogStatus snapshot={catalog} status={status} />
    <div className="broker-tableToolbar">
      <div className="broker-categories" role="group" aria-label={t("broker.category.label")}>
        {([ ["all", "broker.category.all"], ["stock", "broker.category.stocks"], ["etf", "broker.category.etfs"] ] as const).map(([value, label]) => <button key={value} aria-pressed={state.category === value} onClick={() => update({ category: value })}>{t(label)}</button>)}
      </div>
      <div className="broker-localSearch"><Icon name="search" /><label className="sr-only" htmlFor="discover-search">{t("broker.table.search")}</label><input ref={input} id="discover-search" type="search" autoComplete="off" placeholder={t("broker.table.search")} value={state.query} onChange={event => update({ query: event.target.value })} /></div>
    </div>
    <FinancialTable rows={rows} mode="discover" sort={state.sort} onSort={sort => update({ sort })} />
    {status !== "error" && !result.total && <div className="broker-empty"><p>{t("broker.table.empty")}</p><button className="broker-back" onClick={() => { update({ query: "", category: "all" }); input.current?.focus(); }}>{t("broker.table.reset")}</button></div>}
    <div className="broker-tableFooter"><p role="status">{plural("broker.table.results", result.total)}</p><div className="broker-pagination"><button disabled={result.page === 1} onClick={() => update({ page: result.page - 1 })}>{t("broker.table.previous")}</button><span>{t("broker.table.page")} {number(result.page)} {t("broker.table.of")} {number(result.pages)}</span><button disabled={result.page === result.pages} onClick={() => update({ page: result.page + 1 })}>{t("broker.table.next")}</button></div></div>
    <p className="broker-secondary">{t("broker.catalog.priceNote")}</p>
  </section>;
}
