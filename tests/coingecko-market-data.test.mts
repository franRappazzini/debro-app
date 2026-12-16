import {afterEach,test} from "node:test";
import assert from "node:assert/strict";
import {createCoinGeckoAdapter as createAdapter,money} from "../lib/market-data/coingecko/adapter.mts";
import {normalizeSparkline,sparklineMaxPoints,sparklineTrend} from "../lib/market-data/returns.mts";
import {verifiedAssets} from "../lib/market-data/verified-assets.mts";
const fixtureAssets=verifiedAssets.filter(a=>["aaplx","abbvx","spyx"].includes(a.assetId));
const createCoinGeckoAdapter=(options: Parameters<typeof createAdapter>[0]={})=>createAdapter({assets:fixtureAssets,...options});
const old=process.env.COINGECKO_API_KEY;afterEach(()=>{if(old===undefined)delete process.env.COINGECKO_API_KEY;else process.env.COINGECKO_API_KEY=old});
function response(url:string){
 if(url.includes("coins/markets")){const params=new URL(url).searchParams,includeChanges=(params.get("price_change_percentage")??"").split(",").includes("24h");const sparkline=params.get("sparkline")==="true";return Response.json(fixtureAssets.map(a=>({id:a.coinGeckoId,name:a.name,image:"https://coin-images.coingecko.com/test.png",current_price:a.assetId==="abbvx"?null:"12.34",price_change_percentage_24h:includeChanges?(a.assetId==="abbvx"?99:"-1.2"):null,price_change_percentage_7d_in_currency:a.assetId==="spyx"?null:-3.5,price_change_percentage_30d_in_currency:4.25,price_change_percentage_1y_in_currency:a.assetId==="aaplx"?null:0,sparkline_in_7d:sparkline?{price:[10,10.5,9.8,11]}:undefined,last_updated:"2026-12-01T00:00:00Z"})))}
 if(url.includes("rwas/markets")){const type=new URL(url).searchParams.get("asset_type");return Response.json(fixtureAssets.filter(a=>a.classification===type).map(a=>({id:a.rwaId,asset_type:type,tokenized_market_data:{current_price:a.assetId==="abbvx"?284.58:777,price_change_percentage_24h:a.assetId==="abbvx"?-2.64718:2,last_updated:"2026-12-01T01:00:00Z"}})))}
 return Response.json({data:fixtureAssets.map(a=>({attributes:{address:a.mint,coingecko_coin_id:a.coinGeckoId,decimals:a.decimals,market_cap_usd:"0",fdv_usd:null,total_reserve_in_usd:"0",volume_usd:{h24:"0"}}}))});
}
test("registry preserves verified identities and uses verified RWA classifications",()=>{
 assert.equal(verifiedAssets.length,108);assert.equal(verifiedAssets.filter(a=>a.classification==="stock").length,90);assert.equal(verifiedAssets.filter(a=>a.classification==="etf").length,17);assert.equal(verifiedAssets.filter(a=>a.classification==="unknown").length,1);assert.equal(new Set(verifiedAssets.map(a=>a.mint)).size,108);
 const abb=verifiedAssets.find(a=>a.assetId==="abbvx")!;assert.equal(abb.rwaId,"abbvie");assert.equal(abb.coinGeckoId,"abbvie-xstock");assert.equal(abb.classification,"stock");
});
test("primary and AbbVie fallback keep price, change, scope and provider timestamps together",async()=>{
 process.env.COINGECKO_API_KEY="fixture-secret";let calls=0;const paths:string[]=[];
 const adapter=createCoinGeckoAdapter({fetcher:async input=>{calls++;paths.push(String(input));return response(String(input))},now:()=>1000});const result=await adapter.getMarketData();
 const a=result.assets.find(x=>x.assetId==="aaplx")!,abb=result.assets.find(x=>x.assetId==="abbvx")!;
 assert.equal(calls,4);assert.ok(paths.every(p=>!p.includes("token_price")));const marketRequest=new URL(paths.find(p=>p.includes("coins/markets"))!);assert.equal(marketRequest.searchParams.get("price_change_percentage"),"24h,7d,30d,1y");assert.equal(marketRequest.searchParams.get("sparkline"),"true");assert.equal(a.indicativePriceUsd,"12.34");assert.equal(a.change24hPercent,"-1.2");assert.equal(a.priceScope,"individual_xstock");assert.equal(a.providerTimestamp,"2026-12-01T00:00:00Z");
 assert.equal(abb.indicativePriceUsd,"284.58");assert.equal(abb.change24hPercent,"-2.64718");assert.equal(abb.priceScope,"aggregated_rwa");assert.equal(abb.providerTimestamp,"2026-12-01T01:00:00Z");assert.equal(abb.volume24hUsd,"0");assert.equal(abb.eligibleForValuation,false);assert.equal(abb.priceUnitCompatibility,"unverified");await adapter.getMarketData();assert.equal(calls,4);
});
test("uses the complete verified RWA pair when the individual change is missing",async()=>{
 process.env.COINGECKO_API_KEY="fixture-secret";const adapter=createCoinGeckoAdapter({fetcher:async input=>{const url=String(input);if(url.includes("coins/markets"))return Response.json(fixtureAssets.map(a=>({id:a.coinGeckoId,name:a.name,current_price:a.assetId==="abbvx"?"280":"4",price_change_percentage_24h:a.assetId==="abbvx"?null:"0"})));return response(url)}});
 const result=await adapter.getMarketData(),abb=result.assets.find(a=>a.assetId==="abbvx")!,primary=result.assets.find(a=>a.assetId==="aaplx")!;
 assert.equal(abb.indicativePriceUsd,"284.58");assert.equal(abb.change24hPercent,"-2.64718");assert.equal(abb.priceScope,"aggregated_rwa");assert.equal(abb.providerTimestamp,"2026-12-01T01:00:00Z");
 assert.equal(primary.indicativePriceUsd,"4");assert.equal(primary.change24hPercent,"0");assert.equal(primary.priceScope,"individual_xstock");
});
test("keeps the available individual price when neither source has a complete change pair",async()=>{
 process.env.COINGECKO_API_KEY="fixture-secret";const adapter=createCoinGeckoAdapter({fetcher:async input=>{const url=String(input);if(url.includes("coins/markets"))return Response.json(fixtureAssets.map(a=>({id:a.coinGeckoId,name:a.name,current_price:"4",price_change_percentage_24h:null})));if(url.includes("rwas/markets")){const type=new URL(url).searchParams.get("asset_type");return Response.json(fixtureAssets.filter(a=>a.classification===type).map(a=>({id:a.rwaId,asset_type:type,tokenized_market_data:{current_price:"5",price_change_percentage_24h:null}})))}return response(url)}});
 const a=(await adapter.getMarketData()).assets[0];assert.equal(a.indicativePriceUsd,"4");assert.equal(a.change24hPercent,null);assert.equal(a.priceScope,"individual_xstock");
});
test("invalid numbers and absent values remain unavailable",()=>{for(const x of [-1,"NaN","", " ", " 1", "0x10", "1x", ".1", "1.", "-1e-999",Infinity])assert.equal(money(x),null);assert.equal(money("0"),"0");assert.equal(money("0.000000000000000000001"),"0.000000000000000000001")});
test("missing credentials yields unavailable without fetching",async()=>{delete process.env.COINGECKO_API_KEY;const r=await createCoinGeckoAdapter({fetcher:async()=>{throw Error("should not fetch")},now:()=>1000}).getMarketData();assert.equal(r.assets.length,3);assert.ok(r.assets.every(a=>a.indicativePriceUsd===null&&a.availability==="unavailable"))});
test("concurrent refreshes deduplicate and stale data expires at the bounded retention",async()=>{
 process.env.COINGECKO_API_KEY="fixture-secret";let time=1000,calls=0,broken=false;
 const get=createCoinGeckoAdapter({now:()=>time,fetcher:async input=>{calls++;return broken?Response.json({bad:true}):response(String(input))}}).getMarketData;
 const [a,b]=await Promise.all([get(),get()]);assert.equal(calls,4);assert.equal(a.assets[0].indicativePriceUsd,b.assets[0].indicativePriceUsd);
 time+=60001;broken=true;const stale=await get();assert.equal(stale.assets[0].priceFreshness,"stale");assert.equal(stale.assets[0].metadataFreshness,"fresh");assert.equal(stale.assets[0].indicativePriceUsd,"12.34");
 time+=900001;const expired=await get();assert.equal(expired.assets[0].priceFreshness,"unavailable");assert.equal(expired.assets[0].indicativePriceUsd,null);
});
test("401 and 403 are redacted and not retried; 429 cools down independently",async()=>{
 process.env.COINGECKO_API_KEY="fixture-secret";for(const code of [401,403]){let count=0;const r=await createCoinGeckoAdapter({fetcher:async()=>{count++;return new Response("fixture-secret",{status:code})}}).getMarketData();assert.equal(count,4);assert.ok(!JSON.stringify(r).includes("fixture-secret"));assert.ok(r.assets.every(a=>a.freshness==="unavailable"))}
 let time=1000,calls=0;const get=createCoinGeckoAdapter({now:()=>time,fetcher:async input=>{if(String(input).includes("coins/markets")){calls++;return new Response("",{status:429,headers:{"Retry-After":"120"}})}return response(String(input))}}).getMarketData;
 const r=await get();assert.equal(r.assets.find(a=>a.assetId==="abbvx")?.priceScope,"aggregated_rwa");await get();assert.equal(calls,1);time+=120001;await get();assert.equal(calls,2);
});
test("mismatched mint, coin identity or decimals suppresses token statistics, not verified coin price",async()=>{
 process.env.COINGECKO_API_KEY="fixture-secret";for(const mutation of [(a:Record<string,unknown>)=>({...a,address:"wrong"}),(a:Record<string,unknown>)=>({...a,coingecko_coin_id:"wrong"}),(a:Record<string,unknown>)=>({...a,decimals:6})]){
 const get=createCoinGeckoAdapter({fetcher:async input=>{const u=String(input);if(!u.includes("tokens/multi"))return response(u);return Response.json({data:fixtureAssets.map((a,i)=>({attributes:i===0?mutation({address:a.mint,coingecko_coin_id:a.coinGeckoId,decimals:8,market_cap_usd:"1"}):{address:a.mint,coingecko_coin_id:a.coinGeckoId,decimals:8}}))})}}).getMarketData;
 const first=(await get()).assets[0];assert.equal(first.marketCapUsd,null);assert.equal(first.indicativePriceUsd,"12.34");}
});
test("on-chain valuation evidence stays tied to the exact mint and statistics observation", async()=>{
 process.env.COINGECKO_API_KEY="fixture-secret";
 const apple=fixtureAssets.find(a=>a.assetId==="aaplx")!;
 const get=createCoinGeckoAdapter({assets:[apple],now:()=>1000,fetcher:async input=>{
  const url=String(input);if(!url.includes("tokens/multi"))return response(url);
  return Response.json({data:[{attributes:{address:apple.mint,coingecko_coin_id:apple.coinGeckoId,decimals:apple.decimals,
   total_supply:"15376017448776.0",normalized_total_supply:"153760.17448776",price_usd:"350.7646616487",fdv_usd:"53933635.5792434"}}]});
 }}).getMarketData;
 const [value]=(await get([apple.assetId])).assets;
 assert.deepEqual(value.onchainValuation,{rawSupply:"15376017448776.0",normalizedSupply:"153760.17448776",priceUsd:"350.7646616487",fdvUsd:"53933635.5792434"});
 assert.equal(value.statisticsFreshness,"fresh");
});
test("limits token batches and concurrency while isolating failed statistics batches",async()=>{
 process.env.COINGECKO_API_KEY="fixture-secret";const assets=Array.from({length:45},(_,i)=>({...verifiedAssets[0],assetId:`asset${i}`,mint:`mint${i}`,coinGeckoId:`coin${i}`}));
 let active=0,maximum=0;const sizes:number[]=[];
 const get=createCoinGeckoAdapter({assets,fetcher:async input=>{active++;maximum=Math.max(maximum,active);await new Promise(resolve=>setTimeout(resolve,2));try{const url=String(input);if(url.includes("coins/markets"))return Response.json(assets.map(a=>({id:a.coinGeckoId,name:a.name,current_price:"1"})));if(url.includes("rwas/markets"))return Response.json([]);
 const mints=url.split("?")[0].split("/").at(-1)!.split(",");sizes.push(mints.length);if(mints.includes("mint20"))return new Response("",{status:403});return Response.json({data:mints.map(m=>({attributes:{address:m,decimals:8,coingecko_coin_id:assets.find(a=>a.mint===m)?.coinGeckoId,market_cap_usd:"42"}}))});}finally{active--}}}).getMarketData;
 const r=await get();assert.equal(maximum,3);assert.deepEqual(sizes.sort((a,b)=>a-b),[5,20,20]);assert.equal(r.assets[0].marketCapUsd,"42");assert.equal(r.assets[20].marketCapUsd,null);assert.equal(r.assets[40].marketCapUsd,"42");assert.equal(r.assets[20].indicativePriceUsd,"1");
});

test("transient upstream errors retry once without exposing credentials",async()=>{
 process.env.COINGECKO_API_KEY="fixture-secret";let calls=0;
 const result=await createCoinGeckoAdapter({fetcher:async()=>{calls++;return new Response("fixture-secret",{status:503})}}).getMarketData();
 assert.equal(calls,8);assert.ok(result.assets.every(a=>a.indicativePriceUsd===null));assert.ok(!JSON.stringify(result).includes("fixture-secret"));
});

test("a targeted lookup cannot replace a newer observation with a later-retrieved older price", async () => {
  process.env.COINGECKO_API_KEY = "fixture-secret";
  const apple = fixtureAssets.find(asset => asset.assetId === "aaplx")!;
  const get = createCoinGeckoAdapter({ assets: [apple], now: () => clock, fetcher: async input => {
    const url = new URL(String(input));
    if (!url.pathname.endsWith("/coins/markets")) return response(String(input));
    paths.push(url);
    return Response.json([{ id: apple.coinGeckoId, name: apple.name, current_price: price,
      price_change_percentage_24h: change, price_change_percentage_7d_in_currency: week,
      sparkline_in_7d: url.searchParams.get("sparkline") === "true" ? { price: sparkline } : undefined,
      last_updated: observedAt }]);
  }}).getMarketData;
  const at = Date.parse("2026-12-01T00:02:00Z");
  let clock = at, price = "200", change = "5", week = "5", sparkline = [10, 11, 12], observedAt = new Date(at - 5_000).toISOString();
  const paths: URL[] = [];
  const before = (await get()).assets[0];
  assert.equal(before.returns?.change7dPercent, "5");
  clock += 61_000;
  price = "150";
  change = "-1";
  week = "9";
  sparkline = [90, 91];
  observedAt = new Date(at - 15_000).toISOString();

  const retained = await get(["aaplx"]);
  assert.equal(retained.retrievedAt, clock);
  assert.equal(retained.assets[0].priceRetrievedAt, at);
  assert.equal(retained.assets[0].providerTimestamp, before.providerTimestamp);
  assert.equal(retained.assets[0].indicativePriceUsd, "200");
  assert.equal(retained.assets[0].change24hPercent, "5");
  // The whole older-but-newer-observed price observation is retained, so its
  // returns and series stay together instead of mixing with the late response.
  assert.equal(retained.assets[0].returns?.change7dPercent, "5");
  assert.deepEqual(retained.assets[0].sparkline7d, [10, 11, 12]);
  assert.equal(retained.assets[0].priceFreshness, "stale");
  assert.equal(paths[1].searchParams.get("ids"), apple.coinGeckoId);
  // Targeted per-asset refreshes never request the sparkline payload.
  assert.equal(paths[0].searchParams.get("sparkline"), "true");
  assert.equal(paths[1].searchParams.get("sparkline"), "false");

  clock += 61_000;
  price = "201";
  observedAt = new Date(at + 500).toISOString();
  const [updated] = (await get(["aaplx"])).assets;
  assert.equal(updated.indicativePriceUsd, "201");
  assert.equal(updated.priceRetrievedAt, clock);
  assert.equal(updated.providerTimestamp, observedAt);
  assert.equal(updated.returns?.change7dPercent, "9");
  // A newer targeted observation omits the series (sparkline=false): the last
  // compatible series and its retrieval time are preserved independently of the
  // refreshed headline price.
  assert.deepEqual(updated.sparkline7d, [10, 11, 12]);
  assert.equal(updated.sparklineRetrievedAt, at);
});

test("multi-period returns and the sparkline stay with the individual xStock price observation", async () => {
  process.env.COINGECKO_API_KEY = "fixture-secret";
  const result = await createCoinGeckoAdapter({ now: () => 1000, fetcher: async input => response(String(input)) }).getMarketData();
  const aapl = result.assets.find(a => a.assetId === "aaplx")!;
  const abbv = result.assets.find(a => a.assetId === "abbvx")!;
  const spy = result.assets.find(a => a.assetId === "spyx")!;
  // Complete, negative, zero and null values stay distinct: zero is a real return.
  assert.deepEqual(aapl.returns, { change7dPercent: "-3.5", change30dPercent: "4.25", change1yPercent: null });
  // A valid zero is a real return, not a missing value.
  assert.deepEqual(spy.returns, { change7dPercent: null, change30dPercent: "4.25", change1yPercent: "0" });
  assert.equal(abbv.returns, null);
  assert.deepEqual(aapl.sparkline7d, [10, 10.5, 9.8, 11]);
  // AbbVie is priced from the aggregated RWA reference: the individual-token
  // series is never attached to that headline price.
  assert.equal(abbv.priceScope, "aggregated_rwa");
  assert.equal(abbv.returns, null);
  assert.equal(abbv.sparkline7d, null);
});

test("an omitted series stays distinct from an explicitly unavailable or incompatible one", async () => {
  process.env.COINGECKO_API_KEY = "fixture-secret";
  const apple = fixtureAssets[0];
  const run = async (row: Record<string, unknown>) => {
    const adapter = createCoinGeckoAdapter({ assets: [apple], now: () => 1000, fetcher: async input => {
      const url = String(input);
      if (url.includes("coins/markets")) return Response.json([{ id: apple.coinGeckoId, name: apple.name,
        current_price: "12", price_change_percentage_24h: "1", last_updated: "2026-12-01T00:00:00Z", ...row }]);
      return response(url);
    } });
    return (await adapter.getMarketData()).assets[0];
  };
  // Not requested/returned: unknown, so a shared cache may keep an older series.
  const omitted = await run({});
  assert.equal(omitted.sparkline7d, undefined);
  assert.equal(omitted.sparklineRetrievedAt, null);
  // Requested but empty or malformed: explicitly unavailable at a known time.
  for (const series of [{ price: [] }, { price: [1, "2"] }, { price: [1, -2] }, {}]) {
    const value = await run({ sparkline_in_7d: series });
    assert.equal(value.sparkline7d, null, JSON.stringify(series));
    assert.equal(value.sparklineRetrievedAt, 1000);
  }
  // The aggregated RWA headline has no compatible individual-token series.
  const aggregate = await run({ current_price: null, sparkline_in_7d: { price: [1, 2] } });
  assert.equal(aggregate.priceScope, "aggregated_rwa");
  assert.equal(aggregate.sparkline7d, null);
  assert.equal(aggregate.sparklineRetrievedAt, null);
});

test("malformed, empty or nonpositive sparklines are rejected without affecting the price", async () => {
  process.env.COINGECKO_API_KEY = "fixture-secret";
  for (const series of [undefined, [], [1, "2"], [1, Number.NaN], [1, 0], [1, -2], [1, Infinity], "1,2,3"]) {
    const adapter = createCoinGeckoAdapter({ now: () => 1000, assets: [fixtureAssets[0]], fetcher: async input => {
      const url = String(input);
      if (url.includes("tokens/multi")) return response(url);
      if (url.includes("rwas/markets")) return Response.json([]);
      return Response.json([{ id: fixtureAssets[0].coinGeckoId, name: fixtureAssets[0].name, current_price: "12.34", price_change_percentage_24h: "-1.2", sparkline_in_7d: { price: series } }]);
    } });
    const [value] = (await adapter.getMarketData()).assets;
    assert.equal(value.sparkline7d, null, JSON.stringify(series));
    assert.equal(value.indicativePriceUsd, "12.34");
  }
});

test("a stale observation keeps its last good returns and sparkline without inventing a new series", async () => {
  process.env.COINGECKO_API_KEY = "fixture-secret";
  const apple = fixtureAssets[0];
  let clock = 1000, broken = false;
  const get = createCoinGeckoAdapter({ assets: [apple], now: () => clock, fetcher: async input => {
    const url = String(input);
    if (url.includes("coins/markets")) {
      if (broken) throw new Error("network down");
      return Response.json([{ id: apple.coinGeckoId, name: apple.name, current_price: "12", price_change_percentage_24h: "1", price_change_percentage_7d_in_currency: "2.5", price_change_percentage_30d_in_currency: "-4", sparkline_in_7d: { price: [1, 2, 3] } }]);
    }
    if (url.includes("rwas/markets")) return Response.json([]);
    return response(url);
  } }).getMarketData;
  const first = (await get()).assets[0];
  assert.equal(first.returns?.change7dPercent, "2.5");
  assert.deepEqual(first.sparkline7d, [1, 2, 3]);
  clock += 61_000;
  broken = true;
  const stale = (await get()).assets[0];
  assert.equal(stale.priceFreshness, "stale");
  assert.equal(stale.indicativePriceUsd, "12");
  assert.deepEqual(stale.returns, first.returns);
  assert.deepEqual(stale.sparkline7d, first.sparkline7d);
});

test("sparkline normalization keeps provider order, bounds length and preserves trend direction", () => {
  assert.deepEqual(normalizeSparkline([3, 1, 2]), [3, 1, 2]);
  assert.equal(normalizeSparkline(Array.from({ length: 500 }, (_, i) => i + 1))!.length, sparklineMaxPoints);
  assert.equal(sparklineTrend([5, 1, 2]), "down");
  assert.equal(sparklineTrend([2, 5, 9]), "up");
  assert.equal(sparklineTrend([4, 1, 4]), "flat");
  assert.equal(sparklineTrend([4]), null);
  assert.equal(sparklineTrend(null), null);
});

test("web catalog and targeted reads request only 24h data; shared clients still receive history", async () => {
  process.env.COINGECKO_API_KEY = "fixture-secret";
  const requests: URL[] = [];
  let clock = 1_000;
  const adapter = createCoinGeckoAdapter({
    now: () => clock,
    fetcher: async input => {
      const url = String(input);
      requests.push(new URL(url));
      return response(url);
    },
  });
  const current = await adapter.getMarketData(undefined, { includeHistory: false });
  assert.equal(requests.length, 4);
  const aapl = current.assets.find(asset => asset.assetId === "aaplx")!;
  assert.equal(aapl.indicativePriceUsd, "12.34");
  assert.equal(aapl.change24hPercent, "-1.2");
  for (const key of ["returns", "sparkline7d", "sparklineRetrievedAt"]) assert.ok(!(key in aapl));
  await adapter.getMarketData(["aaplx"], { includeHistory: false });
  assert.equal(requests.length, 4);

  clock += 61_000;
  await adapter.getMarketData(["aaplx"], { includeHistory: false });
  assert.equal(requests.length, 5);
  for (const market of requests.filter(url => url.pathname.endsWith("/coins/markets"))) {
    assert.equal(market.searchParams.get("price_change_percentage"), "24h");
    assert.equal(market.searchParams.get("sparkline"), "false");
  }
  const shared = await adapter.getMarketData();
  assert.deepEqual(shared.assets.find(asset => asset.assetId === "aaplx")?.sparkline7d, [10, 10.5, 9.8, 11]);
});
