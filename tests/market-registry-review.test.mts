import {test} from "node:test";
import assert from "node:assert/strict";
import {reviewRegistry,validIsin} from "../lib/market-data/registry-review.mts";
import {verifiedAssets} from "../lib/market-data/verified-assets.mts";
const mint=verifiedAssets[0].mint, mint2=verifiedAssets[1].mint;
const account={owner:"TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",executable:false,data:{program:"spl-token",space:82,parsed:{type:"mint",info:{isInitialized:true,decimals:6}}}};
const issuer=(address:string,symbol="AAPLx")=>({id:`issuer-${symbol}`,symbol,name:"Apple xStock",isin:"CH1436219187",underlyingIsin:"US0378331005",underlying:{symbol:"AAPL",isin:"US0378331005",type:"Equity"},isTradingHalted:false,trading:{isTradingHalted:false},deployments:[{network:"Solana",address,chainId:null}]});
const run=(markets:unknown[],coins:unknown[],issuers:unknown[],accounts=new Map<string,unknown>([[mint,account],[mint2,account]]))=>reviewRegistry(markets,coins,issuers,accounts,"2026-12-01");
test("registry review verifies identity, program and observed decimals",()=>{
 const r=run([{id:"apple"}],[{id:"apple",platforms:{solana:mint}}],[issuer(mint)]);
 assert.equal(r.rows.length,1);assert.equal(r.rows[0].decimals,6);assert.equal(r.rows[0].issuerClassification,"stock");assert.equal(r.rows[0].underlyingIsin,"US0378331005");
 assert.ok(validIsin("US0378331005"));assert.ok(!validIsin("US0378331006"));
});
test("conflicting mints and duplicate IDs are excluded rather than merged",()=>{
 const sameMint=run([{id:"a"},{id:"b"}],[{id:"a",platforms:{solana:mint}},{id:"b",platforms:{solana:mint}}],[issuer(mint)]);
 assert.equal(sameMint.rows.length,0);assert.equal(sameMint.exclusions["conflicting identity"],2);
 const conflict=run([{id:"a"}],[{id:"a",platforms:{solana:mint}}],[issuer(mint),{...issuer(mint2,"OTHER"),id:"issuer-AAPLx"}]);assert.equal(conflict.exclusions["conflicting issuer identity"],1);
 const duplicated=run([{id:"a"},{id:"a"}],[{id:"a",platforms:{solana:mint}}],[issuer(mint)]);
 assert.equal(duplicated.rows.length,0);assert.equal(duplicated.exclusions["ambiguous CoinGecko ID"],2);
});
test("halted, ambiguous and uninitialized assets cannot poison valid candidates",()=>{
 const values=[issuer(mint),{...issuer(mint2,"BADx"),isTradingHalted:true}];
 const r=run([{id:"a"},{id:"b"}],[{id:"a",platforms:{solana:mint}},{id:"b",platforms:{solana:mint2}}],values);
 assert.equal(r.rows.length,1);assert.equal(r.exclusions["halted or unknown status"],1);
 const invalid=run([{id:"a"}],[{id:"a",platforms:{solana:mint}}],[issuer(mint)],new Map([[mint,{...account,executable:true}]]));
 assert.equal(invalid.rows.length,0);assert.equal(invalid.exclusions["unverified mint account"],1);
 const ambiguous=run([{id:"a"}],[{id:"a",platforms:{solana:mint}}],[issuer(mint),issuer(mint,"ALT")]);assert.equal(ambiguous.exclusions["missing or ambiguous issuer mint"],1);
});
