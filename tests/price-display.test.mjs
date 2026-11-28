import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { jsx } from 'react/jsx-runtime';

const source=ts.transpileModule(readFileSync(new URL('../app/design-preview/reference-prices.tsx',import.meta.url),'utf8'),{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.CommonJS}}).outputText;
function compile(quote,now){
  let ticks=0;
  const timers=[],listeners=new Map();
  const freshness=(value,clock)=>{
    if(!value||value.priceUsd==null||value.receivedAt==null||clock>=(value.staleUntil??value.expiresAt))return 'unavailable';
    return clock<value.expiresAt?'fresh':'stale';
  };
  const compiled={exports:{}};
  const document={visibilityState:'visible',addEventListener:(name,callback)=>listeners.set(name,callback),removeEventListener:()=>{}};
  vm.runInNewContext(source,{
    exports:compiled.exports,module:compiled,document,
    window:{addEventListener:(name,callback)=>listeners.set(name,callback),removeEventListener:()=>{}},
    setTimeout:(callback,delay)=>{timers.push({callback,delay});return timers.length;},clearTimeout:()=>{},
    require:name=>{
      if(name==='react')return {useState:()=>[0,()=>ticks++],useEffect:callback=>callback()};
      if(name==='react/jsx-runtime')return {jsx};
      if(name==='@tanstack/react-query')return {useQueries:()=>[{data:quote}],useQueryClient:()=>({})};
      if(name.includes('data/prices'))return {priceClock:()=>now(),priceOptions:()=>({}),currentPrice:(value,clock)=>freshness(value,clock)==='unavailable'?null:value.priceUsd,priceFreshness:freshness};
      if(name.includes('i18n'))return {getI18n:()=>({t:key=>key,plural:(_key,count)=>String(count),currency:value=>`$${value}`})};
      throw Error(name);
    },
  });
  return {exports:compiled.exports,timers,listeners,ticks:()=>ticks};
}
test('the real price hook schedules fresh cutoff, labels stale data and drops it at the stale deadline',()=>{
  let now=1000;
  const asset={id:'aaplx',issuerId:'issuer',ticker:'AAPLx',mint:'exact'};
  const quote={...asset,priceUsd:100,receivedAt:900,expiresAt:1250,staleUntil:4000,source:'stage'};
  const {exports:module,timers,listeners,ticks}=compile(quote,()=>now);
  const first=module.usePriceViews([asset]).get(asset.id);
  assert.equal(first.priceUsd,100);assert.equal(first.freshness,'fresh');
  assert.equal(timers[0].delay,250,'the fresh cutoff must not wait for a 1s polling tick');
  assert.equal(module.priceViewNote(first),undefined);
  assert.equal(ticks(),0);
  now=1250;timers[0].callback();
  const stale=module.usePriceViews([asset]).get(asset.id);
  assert.equal(stale.priceUsd,100);assert.equal(stale.freshness,'stale');
  assert.match(module.priceViewNote(stale),/broker\.price\.stale/);
  assert.equal(timers[1].delay,2750,'the stale display deadline must be scheduled separately');
  now=4000;timers[1].callback();assert.equal(ticks(),2);
  const expired=module.usePriceViews([asset]).get(asset.id);
  assert.equal(expired.priceUsd,null);assert.equal(expired.freshness,'unavailable');
  listeners.get('focus')();listeners.get('visibilitychange')();assert.equal(ticks(),4);
});
test('an unobserved asset stays unavailable and no stale annotation is produced',()=>{
  const asset={id:'aaplx',issuerId:'issuer',ticker:'AAPLx',mint:'exact'};
  const {exports:module}=compile(null,()=>1000);
  const view=module.usePriceViews([asset]).get(asset.id);
  assert.equal(view.priceUsd,null);assert.equal(view.freshness,'unavailable');
  assert.equal(module.priceViewNote(view),undefined);
});
test('the numeric compatibility hook derives the same bounded price',()=>{
  let now=1000;
  const asset={id:'aaplx',issuerId:'issuer',ticker:'AAPLx',mint:'exact'};
  const quote={...asset,priceUsd:100,receivedAt:900,expiresAt:1250,staleUntil:4000,source:'stage'};
  const {exports:module}=compile(quote,()=>now);
  assert.equal(module.useReferencePrices([asset]).get(asset.id),100);
  now=4000;assert.equal(module.useReferencePrices([asset]).get(asset.id),null);
});
