import { test } from "node:test";
import assert from "node:assert/strict";
import { QueryClient } from "@tanstack/react-query";
import { marketDataOptions } from "../lib/data/queries.mts";
import { marketPrice, marketPercent, marketCompact, marketView, researchHref, searchMarket } from "../app/broker/market-presentation.mts";
import { sortFinancialRows } from "../app/broker/sorting.mts";
test("market formatting retains legitimate zero, signs, precision and missing values",()=>{
 assert.equal(marketPercent("0"),"0.00%");assert.equal(marketPercent("1.2"),"+1.20%");assert.equal(marketPercent("-1.2"),"-1.20%");
 assert.equal(marketPrice(null),"—");assert.equal(marketPrice("1e-999"),"—");assert.equal(marketPrice("0.000123"),"$0.000123");assert.equal(marketPrice("1e-25"),"$0.0000000000000000000000001");assert.equal(marketCompact(null),"—");
 assert.equal(researchHref("aaplx"),"/assets/aaplx?network=mainnet");
});
test("one market query deduplicates consumers and uses the authenticated endpoint",async()=>{
 const old=globalThis.fetch;let calls=0;globalThis.fetch=async (input,init)=>{calls++;assert.equal(input,"/api/assets/market-data?history=0");assert.equal(init?.credentials,"same-origin");return Response.json({assets:[],retrievedAt:0})};
 try{const client=new QueryClient();await Promise.all([client.fetchQuery(marketDataOptions),client.fetchQuery(marketDataOptions)]);assert.equal(calls,1);assert.equal(marketDataOptions.staleTime,60_000);client.clear()}finally{globalThis.fetch=old}
});
test("numeric sorting keeps missing prices last in both directions",()=>{
 const rows=[{asset:{ticker:"A",type:null,exchange:null,priceUsd:null,change:null}},{asset:{ticker:"B",type:null,exchange:null,priceUsd:2,change:null}},{asset:{ticker:"C",type:null,exchange:null,priceUsd:1,change:null}}];
 assert.deepEqual(sortFinancialRows(rows,{key:"price",direction:"ascending"}).map(r=>r.asset.ticker),["C","B","A"]);
 assert.deepEqual(sortFinancialRows(rows,{key:"price",direction:"descending"}).map(r=>r.asset.ticker),["B","C","A"]);
});

test("market search matches names and symbols case-insensitively",()=>{
 const assets=[{name:"Apple xStock",symbol:"AAPLx"},{name:"NVIDIA xStock",symbol:"NVDAx"}];
 assert.equal(searchMarket(" aApL ",assets)[0].symbol,"AAPLx");assert.equal(searchMarket("nvidia",assets)[0].symbol,"NVDAx");assert.equal(searchMarket("",assets).length,0);
});

test("research presentation identifies Solana and does not infer classification",()=>{
 const asset={assetId:"x",symbol:"Xx",name:"Example",classification:"unknown",imageUrl:null,priceScope:null,indicativePriceUsd:null,change24hPercent:null} as unknown as Parameters<typeof marketView>[0];
 const result=marketView(asset);assert.equal(result.exchange,"Solana");assert.equal(result.type,null);assert.equal(result.priceUsd,null);
});
