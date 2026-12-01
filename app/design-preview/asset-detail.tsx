"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useIsFetching, useQueryClient } from "@tanstack/react-query";
import { notFound } from "next/navigation";
import { Disclosure, IconButton, InvestmentTicket, KeyValueList, StateMessage, Surface, Tabs, type TradeSide } from "@/components/ui";
import { catalogOptions } from "@/lib/data/queries.mts";
import { getI18n } from "@/lib/i18n/index.mts";
import { endpoints, type Asset, type Catalog } from "@/lib/xstocks/catalog.mts";
import { catalogSnapshot } from "@/lib/xstocks/view.mts";
import AssetLogo from "./asset-logo";
import BackButton from "./back-button";
import { findCatalogAsset, catalogCharts } from "./catalog-presentation.mts";
import { CatalogContent, useSnapshotStatus } from "./catalog-status";
import { useReferencePrices } from "./reference-prices";
import ChartPanel from "./chart-panel";
import AssetActivity from "./asset-activity";
import { useCatalog, unavailableCatalog } from "./catalog-query";
import PageSkeleton from "./page-skeleton";

function DetailSide({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [sticky, setSticky] = useState<"column" | "ticket" | "none">("none");
  const [ticketCanStick, setTicketCanStick] = useState(false);
  useEffect(() => {
    const element = ref.current;
    const ticket = element?.querySelector<HTMLElement>(".ds-ticket");
    const market = element?.querySelector<HTMLElement>(".detail-market");
    if (!ticket || !market) return;
    const update = () => {
      const header = document.querySelector<HTMLElement>(".shell-header")?.getBoundingClientRect().height ?? 56;
      const available = window.innerHeight - header - 24;
      const ticketHeight = ticket.getBoundingClientRect().height;
      const total = ticketHeight + market.getBoundingClientRect().height + 12;
      setSticky(total <= available ? "column" : ticketHeight <= available ? "ticket" : "none");
      const stickyTop = header + 12;
      const marketRect = market.getBoundingClientRect();
      setTicketCanStick(marketRect.top >= stickyTop + ticketHeight + 12 || marketRect.bottom <= stickyTop);
    };
    const observer = new ResizeObserver(update);
    observer.observe(ticket); observer.observe(market);
    window.addEventListener("resize", update); window.addEventListener("scroll", update, { passive: true }); update();
    return () => { observer.disconnect(); window.removeEventListener("resize", update); window.removeEventListener("scroll", update); };
  }, []);
  return <div ref={ref} className="detail-side-column" data-sticky={sticky} data-ticket-can-stick={ticketCanStick}>{children}</div>;
}

function Detail({ asset, catalog }: { asset: Asset; catalog: Catalog }) {
  const { t, date, number, currency } = getI18n();
  const [research, setResearch] = useState<"chart" | "about">("chart");
  const [source, setSource] = useState<"token" | "underlying">("token");
  const [side, setSide] = useState<TradeSide>("buy");
  const [unit, setUnit] = useState<"usd" | "units">("usd");
  const status = useSnapshotStatus(catalogSnapshot(catalog));
  const client = useQueryClient();
  const pending = useIsFetching({ queryKey: catalogOptions.queryKey }) > 0;
  const price = useReferencePrices([asset]).get(asset.id);
  if (status === "error") return <main id="main-content" tabIndex={-1} className="broker-main broker-detail"><CatalogContent back={<BackButton />} snapshot={catalogSnapshot(catalog)}>{null}</CatalogContent></main>;
  const missing = (label: string) => <span className="detail-muted" aria-label={label}>—</span>;
  const value = (value: string | null, label: string) => value || missing(label);
  const issuerUrl = `${endpoints[catalog.environment]}/public/assets/${encodeURIComponent(asset.ticker)}`;
  const about = <div className="detail-about"><h2>{t("detail.about")} {asset.name}</h2><p>{asset.description || t("detail.descriptionUnavailable")}</p><KeyValueList items={[
    { label: t("detail.network"), value: t("broker.catalog.network") }, { label: t("detail.workspace"), value: t(`broker.catalog.${catalog.environment}`) },
    { label: t("detail.verification"), value: t(`broker.catalog.${asset.verification}`) }, { label: t("detail.issuerStatus"), value: t(asset.halted ? "broker.catalog.halted" : "broker.catalog.notHalted") },
  ]}/><Disclosure label={t("detail.technical")}><KeyValueList items={[
    { label: t("broker.detail.tokenIsin"), value: value(asset.tokenIsin, t("detail.valueUnavailable")) }, { label: t("broker.detail.underlyingIsin"), value: value(asset.underlyingIsin, t("detail.valueUnavailable")) },
    { label: t("broker.detail.mint"), value: value(asset.mint, t("detail.valueUnavailable")) }, { label: t("broker.catalog.decimals"), value: asset.decimals === null ? missing(t("detail.valueUnavailable")) : number(asset.decimals) },
    { label: t("broker.catalog.program"), value: value(asset.tokenProgram, t("detail.valueUnavailable")) },
  ]}/><p className="detail-muted">{t("broker.catalog.mintNote")}</p></Disclosure><a href={issuerUrl} target="_blank" rel="noopener noreferrer">{t("broker.detail.source")} ↗</a></div>;
  return <main id="main-content" tabIndex={-1} className="broker-main detail-container"><div className="detail-layout">
    <Surface padding="md" className="detail-research"><div className="detail-identity"><BackButton compact /><AssetLogo src={asset.logo} name={asset.name} size={40}/><div className="detail-identity__copy"><div className="detail-identity__name"><h1>{asset.name}</h1><p>{asset.ticker}</p></div><p className="detail-muted">{[asset.exchange, asset.type && t(`broker.type.${asset.type}`)].filter(Boolean).join(" · ")}</p></div><IconButton label={t("broker.catalog.refresh")} icon="refresh" disabled={pending} aria-busy={pending} onClick={() => { void client.invalidateQueries({ queryKey: catalogOptions.queryKey }); }}/></div>
      {status !== "fresh" && <StateMessage kind={status === "stale" ? "stale" : "unavailable"} title={t(`broker.catalog.${status}`)} />}
      {asset.verification !== "verified" && <StateMessage kind="unavailable" title={t("broker.catalog.unavailable")} />}
      {asset.halted && <StateMessage kind="unavailable" title={t("broker.catalog.halted")} />}
      <div className="detail-price"><span className="detail-muted">{t("detail.indicativePrice")}</span><strong>{price == null ? missing(t("detail.priceUnavailable")) : currency(price)}</strong></div>
      <Tabs label={t("detail.research")} value={research} onChange={setResearch} options={[{ value:"chart", label:t("detail.chart"), content:<ChartPanel details={catalogCharts(asset)} source={source} onSourceChange={setSource}/> }, { value:"about", label:t("detail.about"), content:about }]}/>
      <Disclosure label={t("detail.marketData")}><p>{t("broker.catalog.fresh")} · {t(`broker.catalog.${catalog.environment}`)}</p>{catalog.fetchedAt !== null && <p>{t("broker.catalog.checked")}: {date(new Date(catalog.fetchedAt), { dateStyle:"short", timeStyle:"short" })}</p>}<p>{t("detail.referenceNote")}</p></Disclosure>
    </Surface>
    <DetailSide><InvestmentTicket logo={<AssetLogo src={asset.logo} name={asset.name} size={24}/>} ticker={asset.ticker} name={asset.name} side={side} onSideChange={setSide} unit={unit} onUnitChange={setUnit} labels={{ side:t("detail.side"), buy:t("broker.buy"), sell:t("broker.sell"), denomination:t("detail.denomination"), usd:t("detail.usd"), units:t("detail.units"), percentage:t("detail.percentage"), max:t("detail.max"), unavailable:t("detail.tradingUnavailable"), balance:t("detail.availableBalance"), balanceUnavailable:t("detail.balanceUnavailable") }}/>
    <Surface padding="md" className="detail-market"><h2>{t("detail.marketInfo")}</h2><KeyValueList items={[
      { label:t("detail.assetType"), value:asset.type ? t(`broker.type.${asset.type}`) : missing(t("detail.valueUnavailable")) }, { label:t("detail.underlyingSymbol"), value:value(asset.underlying, t("detail.valueUnavailable")) },
      { label:t("detail.exchange"), value:value(asset.exchange, t("detail.valueUnavailable")) }, { label:t("detail.issuer"), value:t("detail.xstocks") },
    ]}/></Surface></DetailSide><AssetActivity assetId={asset.id} mint={asset.verification === "verified" ? asset.mint : null}/>
  </div></main>;
}
export default function AssetContent({ id }: { id: string }) {
  const { data, isPending } = useCatalog();
  const name = data ? findCatalogAsset(id, data.assets)?.name : undefined;
  useEffect(() => { if (name) document.title = `${name} | ${getI18n().t("brand.name")}`; }, [name]);
  if (!data && isPending) return <PageSkeleton kind="asset" />;
  const catalog = data ?? unavailableCatalog;
  const asset = findCatalogAsset(id, catalog.assets);
  if (!asset) {
    if (catalog.status === "fresh") notFound();
    return <main id="main-content" tabIndex={-1} className="broker-main broker-detail"><CatalogContent back={<BackButton />} snapshot={catalogSnapshot(catalog)}>{null}</CatalogContent></main>;
  }
  return <Detail key={asset.id} asset={asset} catalog={catalog}/>;
}
