"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Disclosure, IconButton, InvestmentTicket, KeyValueList, StateMessage, Surface, Tabs, type TradeSide } from "@/components/ui";
import { getI18n } from "@/lib/i18n/index.mts";
import { verifiedAssets } from "@/lib/market-data/verified-assets.mts";
import { instrumentDetails } from "./chart-data.mts";
import { marketCompact, marketPrice } from "./market-presentation.mts";
import FinancialChange from "./financial-change";
import { useMarketData } from "./market-query";
import AssetLogo from "./asset-logo";
import BackButton from "./back-button";
import ChartPanel from "./chart-panel";
import PageSkeleton from "./page-skeleton";
export default function ResearchDetail({id}:{id:string}) {
 const {t}=getI18n(), query=useMarketData();
 const [tab,setTab]=useState<"chart"|"about">("chart"),[source,setSource]=useState<"token"|"underlying">("token"),[side,setSide]=useState<TradeSide>("buy"),[unit,setUnit]=useState<"usd"|"units">("usd");
 const verified=verifiedAssets.find(a=>a.assetId===id);
 useEffect(()=>{if(verified)document.title=`${verified.name} | ${getI18n().t("brand.name")}`},[verified]);
 if(!verified)notFound();
 if(!query.data&&query.isPending)return <PageSkeleton kind="asset"/>;
 const asset=query.data?.assets.find(a=>a.assetId===id && a.mint===verified.mint && a.network==="solana-mainnet");
 const chart=instrumentDetails.find(d=>d.underlyingIsin===verified.underlyingIsin && d.solanaMintMainnet===verified.mint);
 const details={tokenChart:chart?.tokenChart??null,underlyingChart:chart?.underlyingChart??null};
 const unavailable=!asset || asset.availability==="unavailable";
 const label=(v:string)=> <span className={v==="—"?"detail-muted":undefined}>{v}</span>;
 return <main id="main-content" tabIndex={-1} className="broker-main detail-container"><div className="detail-layout">
  <Surface padding="md" className="detail-research"><div className="detail-identity"><BackButton compact/><AssetLogo src={asset?.imageUrl} name={verified.name} size={40}/><div className="detail-identity__copy"><div className="detail-identity__name"><h1>{asset?.name??verified.name}</h1><p>{verified.symbol}</p></div><p className="detail-muted">{t("market.context")}</p></div><IconButton label={t("broker.catalog.refresh")} icon="refresh" disabled={query.isFetching} onClick={()=>void query.refetch()}/></div>
   {unavailable?<StateMessage kind="unavailable" title={t("discover.unavailable.title")}/>:asset.freshness==="stale"?<StateMessage kind="stale" title={t("market.stale")}/>:null}
   <div className="detail-price"><span className="detail-muted">{t("detail.indicativePrice")}</span><strong>{marketPrice(asset?.indicativePriceUsd??null)}</strong><FinancialChange value={asset?.change24hPercent??null}/>{asset?.priceScope && <span className="detail-muted">{t(asset.priceScope==="aggregated_rwa"?"market.aggregatePrice":"market.individualPrice")}</span>}</div>
   <Tabs label={t("detail.research")} value={tab} onChange={setTab} options={[{value:"chart",label:t("detail.chart"),content:<ChartPanel details={details} source={source} onSourceChange={setSource}/>},{value:"about",label:t("detail.about"),content:<div className="detail-about"><p>{t("market.context")}</p><KeyValueList items={[{label:t("broker.detail.underlyingIsin"),value:verified.underlyingIsin},{label:t("broker.detail.mint"),value:verified.mint}]}/><a href={verified.identitySource} target="_blank" rel="noopener noreferrer">{t("broker.detail.source")} ↗</a></div>}]}/>
   <Disclosure label={t("detail.marketData")}><p>{t("market.note")}</p></Disclosure><a className="detail-muted" href="https://www.coingecko.com/" target="_blank" rel="noopener noreferrer">{t("market.source")}</a>
  </Surface>
  <div className="detail-side-column"><InvestmentTicket logo={<AssetLogo src={asset?.imageUrl} name={verified.name} size={24}/>} ticker={verified.symbol} name={verified.name} side={side} onSideChange={setSide} unit={unit} onUnitChange={setUnit} labels={{side:t("detail.side"),buy:t("broker.buy"),sell:t("broker.sell"),denomination:t("detail.denomination"),usd:t("detail.usd"),units:t("detail.units"),percentage:t("detail.percentage"),max:t("detail.max"),unavailable:t("detail.tradingUnavailable"),balance:t("detail.availableBalance"),balanceUnavailable:t("detail.balanceUnavailable")}}/>
   <Surface padding="md" className="detail-market"><h2>{t("detail.marketInfo")}</h2><p className="detail-muted">{t("market.statsNote")}</p><KeyValueList items={[{label:t("market.volume"),value:label(marketCompact(asset?.volume24hUsd??null))},{label:t("market.cap"),value:label(marketCompact(asset?.marketCapUsd??null))},{label:t("market.liquidity"),value:label(marketCompact(asset?.liquidityUsd??null))},{label:t("market.fdv"),value:label(marketCompact(asset?.fullyDilutedValuationUsd??null))}]}/></Surface></div>
 <Surface padding="md" className="detail-activity"><h2>{t("detail.activity")}</h2><p className="detail-muted">{t("market.holdingsNote")}</p><Link className="detail-link" href="/portfolio">{t("detail.viewPortfolio")}</Link></Surface>
 </div></main>;
}
