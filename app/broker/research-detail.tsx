"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Disclosure, IconButton, KeyValueList, StateMessage, Surface, Tabs } from "@/components/ui";
import { getI18n } from "@/lib/i18n/index.mts";
import { verifiedAssets } from "@/lib/market-data/verified-assets.mts";
import { verifiedCharts } from "./chart-data.mts";
import { marketCompact, marketPrice } from "./market-presentation.mts";
import FinancialChange from "./financial-change";
import { useMarketAsset } from "./market-query";
import AssetLogo from "./asset-logo";
import BackButton from "./back-button";
import ChartPanel from "./chart-panel";
import AssetActivity from "./asset-activity";
import AssetFinancials from "./asset-financials";
import InvestmentOrder from "./investment-order";
import DetailSide from "./detail-side";
export default function ResearchDetail({id}:{id:string}) {
 const {t}=getI18n(), query=useMarketAsset(id);
 const [tab,setTab]=useState<"chart"|"research"|"about">("chart"),[source,setSource]=useState<"token"|"underlying">("token");
 const verified=verifiedAssets.find(a=>a.assetId===id);
 useEffect(()=>{if(verified)document.title=`${verified.name} | ${getI18n().t("brand.name")}`},[verified]);
 if(!verified)notFound();
 const asset=query.data?.assets.find(a=>a.assetId===id && a.mint===verified.mint && a.network==="solana-mainnet");
 const details=verifiedCharts(verified);
 const unavailable=!asset || asset.availability==="unavailable";
 const label=(v:string)=> <span className={v==="—"?"detail-muted":undefined}>{v}</span>;
 return <main id="main-content" tabIndex={-1} className="broker-main detail-container"><div className="detail-layout">
  <Surface padding="md" className="detail-research"><div className="detail-identity"><BackButton compact/><AssetLogo src={asset?.imageUrl} name={verified.name} size={40}/><div className="detail-identity__copy"><div className="detail-identity__name"><h1>{asset?.name??verified.name}</h1><p>{verified.symbol}</p></div><p className="detail-muted">{t(process.env.NEXT_PUBLIC_DEBRO_CANARY === "true" ? "market.contextCanary" : "market.context")}</p></div><IconButton label={t("broker.catalog.refresh")} icon="refresh" disabled={query.isFetching} onClick={()=>void query.refetch()}/></div>
   {query.viewState==="loading"?<StateMessage kind="loading" title={t("detail.loading")}/>:unavailable?<StateMessage kind="unavailable" title={t("discover.unavailable.title")}/>:asset.freshness==="stale" || query.isError?<StateMessage kind="stale" title={t("market.stale")}/>:null}
   <div className="detail-price"><span className="detail-muted">{t("detail.indicativePrice")}</span><strong>{marketPrice(asset?.indicativePriceUsd??null)}</strong><FinancialChange value={asset?.change24hPercent??null}/>{asset?.priceScope && <span className="detail-muted">{t(asset.priceScope==="aggregated_rwa"?"market.aggregatePrice":"market.individualPrice")}</span>}</div>
   <Tabs className="detail-research-tabs" label={t("detail.research")} value={tab} onChange={setTab} options={[{value:"chart",label:t("detail.chart"),content:<ChartPanel details={details} source={source} onSourceChange={setSource}/>},...(process.env.NEXT_PUBLIC_DEBRO_CANARY === "true" ? [{value:"research" as const,label:t("financials.researchTitle"),content:<AssetFinancials key={verified.assetId} assetId={verified.assetId}/>}]:[]),{value:"about",label:t("detail.about"),content:<div className="detail-about"><p>{t(process.env.NEXT_PUBLIC_DEBRO_CANARY === "true" ? "market.contextCanary" : "market.context")}</p><KeyValueList items={[{label:t("broker.detail.underlyingIsin"),value:verified.underlyingIsin},{label:t("broker.detail.mint"),value:verified.mint}]}/><a href={verified.identitySource} target="_blank" rel="noopener noreferrer">{t("broker.detail.source")} ↗</a></div>}]}/>
   <Disclosure label={t("detail.marketData")}><p>{t("market.note")}</p></Disclosure><a className="detail-muted" href="https://www.coingecko.com/" target="_blank" rel="noopener noreferrer">{t("market.source")}</a>
  </Surface>
  <DetailSide quickTrade ticket={<InvestmentOrder asset={verified} logo={<AssetLogo src={asset?.imageUrl} name={verified.name} size={24}/>} />}
   market={<Surface padding="md" className="detail-market"><h2>{t("detail.marketInfo")}</h2><p className="detail-muted">{t("market.statsNote")}</p><KeyValueList items={[{label:t("market.volume"),value:label(marketCompact(asset?.volume24hUsd??null))},{label:t("market.cap"),value:label(marketCompact(asset?.marketCapUsd??null))},{label:t("market.liquidity"),value:label(marketCompact(asset?.liquidityUsd??null))},{label:t("market.fdv"),value:label(marketCompact(asset?.fullyDilutedValuationUsd??null))}]}/></Surface>} />
 {process.env.NEXT_PUBLIC_DEBRO_CANARY === "true" ? <AssetActivity assetId={verified.assetId} mint={verified.mint} />
  : <Surface padding="md" className="detail-activity"><h2>{t("detail.activity")}</h2><p className="detail-muted">{t("market.holdingsNote")}</p><Link className="detail-link" href="/portfolio">{t("detail.viewPortfolio")}</Link></Surface>}
 </div></main>;
}
