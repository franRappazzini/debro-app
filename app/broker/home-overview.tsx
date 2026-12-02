"use client";
import { usePortfolio } from "./portfolio-query";
import { useMarketData } from "./market-query";
import { marketPercent, marketPrice, marketView } from "./market-presentation.mts";
import HomeLayout from "./home/home-layout";
import InvestedAssetsPanel from "./home/invested-assets-panel";
import PositionsPanel from "./home/positions-panel";
import MarketPanel, { MarketPanelLoading } from "./home/market-panel";
import { investedView, positionsView } from "./home/home-view.mts";
export default function HomeOverview() {
  const portfolio=usePortfolio(), market=useMarketData();
  const checkedAt=portfolio.query.data?.fetchedAt ?? null;
  const candidates=(market.data?.assets ?? []).filter(a=>a.indicativePriceUsd!==null && a.priceFreshness==="fresh");
  const rows=candidates.slice(0,4).map(a=>({asset:marketView(a),priceUsd:Number(a.indicativePriceUsd),priceText:marketPrice(a.indicativePriceUsd),changeText:a.change24hPercent===null?undefined:marketPercent(a.change24hPercent)}));
  const status=market.isError || (market.data && market.data.assets.every(a=>a.availability==="unavailable")) ? "error" : market.data?.assets.some(a=>a.priceFreshness==="stale") ? "stale" : "fresh";
  return <HomeLayout invested={<InvestedAssetsPanel view={investedView(portfolio.state,portfolio.total,portfolio.rows,checkedAt)} />} positions={<PositionsPanel view={positionsView(portfolio.state,portfolio.rows)} portfolioHref="/portfolio" discoverHref="/discover" />} market={!market.data&&market.isPending?<MarketPanelLoading />:<MarketPanel rows={rows} status={status} onRefresh={()=>void market.refetch()} refreshing={market.isFetching} discoverHref="/discover"/>}/>;
}
