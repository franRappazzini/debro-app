import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { jsx } from 'react/jsx-runtime';

const source=ts.transpileModule(readFileSync(new URL('../app/design-preview/reference-prices.tsx',import.meta.url),'utf8'),{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.CommonJS}}).outputText;
test('the real price hook schedules exact observation expiry and rechecks on foreground',()=>{
  let now=1000,ticks=0;
  const timers=[],listeners=new Map();
  const asset={id:'aaplx',issuerId:'issuer',ticker:'AAPLx',mint:'exact'};
  const quote={...asset,priceUsd:100,receivedAt:900,expiresAt:1250};
  const add=(name,callback)=>listeners.set(name,callback);
  const compiled={exports:{}};
  const document={visibilityState:'visible',addEventListener:add,removeEventListener:()=>{}};
  vm.runInNewContext(source,{
    exports:compiled.exports,module:compiled,document,
    window:{addEventListener:add,removeEventListener:()=>{}},
    setTimeout:(callback,delay)=>{timers.push({callback,delay});return 1;},clearTimeout:()=>{},
    require:name=>{
      if(name==='react')return {useState:()=>[0,()=>ticks++],useEffect:callback=>callback()};
      if(name==='react/jsx-runtime')return {jsx};
      if(name==='@tanstack/react-query')return {useQueries:()=>[{data:quote}],useQueryClient:()=>({})};
      if(name.includes('data/prices'))return {priceClock:()=>now,priceOptions:()=>({}),currentPrice:(value,clock)=>clock<value.expiresAt?value.priceUsd:null};
      if(name.includes('i18n'))return {};
      throw Error(name);
    },
  });
  assert.equal(compiled.exports.useReferencePrices([asset]).get(asset.id),100);
  assert.equal(timers[0].delay,250,'expiry must not wait for a 1s polling tick');
  now=1250;timers[0].callback();assert.equal(ticks,1);
  assert.equal(compiled.exports.useReferencePrices([asset]).get(asset.id),null);
  listeners.get('focus')();listeners.get('visibilitychange')();assert.equal(ticks,3);
});
