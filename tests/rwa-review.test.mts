import {test} from "node:test";
import assert from "node:assert/strict";
import {reviewRwaMappings} from "../lib/market-data/rwa-review.mts";
const asset={assetId:"abbvx",coinGeckoId:"abbvie-xstock",mint:"XswbinNKyPmzTa5CskMbCPvMW6G5CMnZXZEeQSSQoie"};
const token={id:asset.coinGeckoId,issuer_details:{id:"xstocks-ecosystem"},platforms:{solana:asset.mint}};
const market={id:"abbvie",asset_type:"stock"};
const detail={id:"abbvie",asset_type:"stock",tokens:[token]};
test("maps a distinct RWA ID only through exact token, issuer and mint membership",()=>{
 const result=reviewRwaMappings([asset],[market],{abbvie:detail},"2026-12-02");assert.equal(result.length,1);assert.equal(result[0].rwaId,"abbvie");assert.equal(result[0].coinGeckoId,"abbvie-xstock");assert.equal(result[0].classification,"stock");
 for(const changed of [{...token,id:"abbvie"},{...token,issuer_details:{id:"other"}},{...token,platforms:{solana:asset.mint.toLowerCase()}}])assert.equal(reviewRwaMappings([asset],[market],{abbvie:{...detail,tokens:[changed]}},"2026-12-02").length,0);
 assert.equal(reviewRwaMappings([asset],[market],{abbvie:{...detail,asset_type:"etf"}},"2026-12-02").length,0);
});
test("accepts ETF classification and rejects ambiguous membership",()=>{
 const etf={id:"fund",asset_type:"etf"};const d={id:"fund",asset_type:"etf",tokens:[token]};assert.equal(reviewRwaMappings([asset],[etf],{fund:d},"2026-12-02")[0].classification,"etf");
 assert.equal(reviewRwaMappings([asset],[market,etf],{abbvie:detail,fund:d},"2026-12-02").length,0);
});
