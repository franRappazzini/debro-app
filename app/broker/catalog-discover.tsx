"use client";
import { useRouter, useSearchParams } from "next/navigation";
import { useMarketData } from "./market-query";
import { marketView, researchHref } from "./market-presentation.mts";
import DiscoverPanel from "./discover-panel";
import DiscoverLoading from "./discover-loading";
import { discoverQuery, readDiscoverState, selectDiscoverPage, type DiscoverState } from "./table-data.mts";
export default function CatalogDiscover() {
 const market=useMarketData(), params=useSearchParams(), router=useRouter(), state=readDiscoverState(params);
 if(!market.data && market.isPending)return <DiscoverLoading/>;
 const assets=(market.data?.assets??[]).map(marketView), result=selectDiscoverPage(state,assets);
 const status=(market.isError && !market.data) || !market.data || market.data.assets.every(a=>a.availability==="unavailable") ? "error" : market.data.assets.some(a=>a.freshness==="stale") ? "stale" : "fresh";
 function update(patch:Partial<DiscoverState>){const query=discoverQuery({...state,page:1,...patch});window.history.replaceState(null,"",`${location.pathname}${query?`?${query}`:""}`)}
 return <DiscoverPanel catalog={{assets,fetchedAt:market.data?.retrievedAt??null}} status={status} state={state} result={result} rows={result.rows} refreshing={market.isFetching} onUpdate={update} onRefresh={()=>void market.refetch()} onNavigate={id=>router.push(researchHref(id))}/>;
}
