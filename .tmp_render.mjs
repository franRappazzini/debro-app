import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import * as React from "react";
import { jsx, jsxs, Fragment } from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import { getI18n } from "/Users/fran/orca/workspaces/debro-app/development/lib/i18n/index.mts";

const ROOT = "/Users/fran/orca/workspaces/debro-app/development";
const modules = new Map();

function cx(...v){return v.filter(Boolean).join(" ");}
function Link({href,children,...r}){return jsx("a",{href,...r,children});}
function Surface({as:Tag="div",padding,className,bordered,children,...r}){return jsx(Tag,{...r,className:cx("ds-panel",className),"data-padding":padding,"data-bordered":bordered?"true":undefined,children});}
function Button({children,loading,disabled,...r}){return jsx("button",{...r,type:"button",disabled:disabled||loading,"data-loading":loading?"true":undefined,children});}
function IconButton({label,icon,disabled,className,onClick,...r}){return jsx("button",{...r,type:"button","aria-label":label,"data-icon":icon,disabled,className,onClick,children:jsx("span",{children:icon})});}
function StateMessage({kind,title,description,action}){return jsx("div",{className:"ds-state","data-kind":kind,role:kind==="error"?"alert":"status",children:[jsx("p",{className:"ds-state__title",children:title},"t"),description?jsx("p",{className:"ds-state__description",children:description},"d"):null,action?jsx("div",{className:"ds-state__action",children:action},"a"):null]});}
function Skeleton({width,height,className,label}){return jsx("span",{className:cx("ds-skeleton",className),style:{width,height},role:label?"status":undefined,"aria-label":label,"aria-hidden":label?undefined:true});}
function Disclosure({label,className,children}){return jsx("details",{className,children:[jsx("summary",{children:label}),children]});}
function FinancialText({children,variant,className}){return jsx("span",{className:cx("ds-financial",className),"data-variant":variant,children});}
function AssetIdentity({asset}){return jsx("span",{children:asset.ticker});}

// mock sorting
const sorting = {
  sortFinancialRows: (rows, sort) => [...rows].sort(()=>0),
  toggleSort: (sort,key) => ({key,direction: sort.key===key && sort.direction==="ascending"?"descending":"ascending"}),
};

function load(name, filePath) {
  if (modules.has(name)) return modules.get(name);
  const source = ts.transpileModule(readFileSync(filePath,"utf8"),{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText;
  const compiled = {exports:{}};
  Object.defineProperty(compiled.exports,"__esModule",{value:true});
  modules.set(name,compiled.exports);
  vm.runInNewContext(source,{exports:compiled.exports,module:compiled,require:(id)=>{
    if (id==="react") return React;
    if (id==="react/jsx-runtime") return {jsx,jsxs,Fragment};
    if (id==="next/link") return {__esModule:true,default:Link};
    if (id==="@/lib/i18n/index.mts") return {__esModule:true,getI18n};
    if (id==="@/components/ui/FinancialTable"||id==="./FinancialTable") return {__esModule:true,default:(p)=>jsx("table",{children:p.rows.map(r=>jsx("tr",{children:jsx("td",{children:r.quantity})},r.asset.id))})};
    if (id==="@/components/ui/Surface") return {__esModule:true,default:Surface};
    if (id==="@/components/ui/Button") return {__esModule:true,default:Button};
    if (id==="@/components/ui/IconButton") return {__esModule:true,default:IconButton};
    if (id==="@/components/ui/StateMessage") return {__esModule:true,default:StateMessage};
    if (id==="@/components/ui/Skeleton") return {__esModule:true,default:Skeleton};
    if (id==="@/components/ui/Disclosure") return {__esModule:true,default:Disclosure};
    if (id==="@/components/ui/FinancialText") return {__esModule:true,default:FinancialText};
    if (id==="next/link") return {__esModule:true,default:Link};
    if (id.includes("i18n")) return {__esModule:true,getI18n};
    if (id.includes("portfolio/view")) return {__esModule:true,exactQuantity:(v)=>v};
    if (id==="./asset-identity"||id==="../asset-identity") return {__esModule:true,default:AssetIdentity};
    if (id==="./table-data.mts"||id==="../table-data.mts") return {__esModule:true,sortFinancialRows:sorting.sortFinancialRows,toggleSort:sorting.toggleSort};
    if (id==="./home/home-view.mts"||id==="../home/home-view.mts") return {__esModule:true,investedView:(state,total,rows,checkedAt)=>({kind:state==="loading"?"loading":state==="unavailable"?"unavailable":state==="noWallet"?"unavailable":state==="empty"?"empty":state==="stale"?"stale":total===null||!Number.isFinite(total)||total<0?"partial":"value",total,allocation:null,checkedAt}),allocationSegments:()=>null};
    if (id==="./portfolio-query"||id==="../portfolio-query") return {__esModule:true,usePortfolio:()=>({query:{data:{fetchedAt:1000},isFetching:false,refetch:()=>{}},state:"holdings",rows:[{asset:{id:"fix",ticker:"FIX",name:"Fixture",underlying:"FIX",exchange:null,type:"stock",priceUsd:10,change:null},quantity:"1.23",value:12.3}],total:12.3})};
    if (id==="./portfolio-columns"||id==="../portfolio-columns") return load("portfolio-columns", ROOT+"/app/design-preview/portfolio-columns.tsx");
    if (id==="./portfolio/invested-assets-panel"||id==="../portfolio/invested-assets-panel") return load("invested", ROOT+"/app/design-preview/portfolio/invested-assets-panel.tsx");
    if (id==="./portfolio/allocation-panel"||id==="../portfolio/allocation-panel") return load("alloc", ROOT+"/app/design-preview/portfolio/allocation-panel.tsx");
    if (id==="./home-view.mts") return {__esModule:true,investedView:(state,total,rows,checkedAt)=>({kind:state==="loading"?"loading":state==="unavailable"?"unavailable":state==="noWallet"?"unavailable":state==="empty"?"empty":state==="stale"?"stale":total===null||!Number.isFinite(total)||total<0?"partial":"value",total,allocation:null,checkedAt})};
    if (id.includes("allocation-bar")) return {__esModule:true,default:(p)=>jsx("div",{children:"ALLOC"})};
    throw new Error("Unresolved: "+id);
  },console});
  return compiled.exports;
}

// load portfolio-table
const mod = load("portfolio-table", ROOT+"/app/design-preview/portfolio-table.tsx");
const html = renderToStaticMarkup(jsx(mod.default,{}));
console.log(html.slice(0,3000));
