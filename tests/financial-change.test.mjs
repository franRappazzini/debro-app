import assert from "node:assert/strict";
import test from "node:test";
import {readFileSync} from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import {jsx,jsxs,Fragment} from "react/jsx-runtime";
import {renderToStaticMarkup} from "react-dom/server";
import * as presentation from "../app/broker/market-presentation.mts";
const source=ts.transpileModule(readFileSync(new URL("../app/broker/financial-change.tsx",import.meta.url),"utf8"),{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const compiled={exports:{}};vm.runInNewContext(source,{exports:compiled.exports,module:compiled,require(id){if(id==="react/jsx-runtime")return{jsx,jsxs,Fragment};if(id==="./market-presentation.mts")return presentation;throw Error(id)}});
const render=value=>renderToStaticMarkup(jsx(compiled.exports.default,{value}));
test("percentage changes use semantic colors, signs, neutral zero and muted missing state",()=>{
 assert.match(render("1.2"),/data-tone="positive">\+1\.20%/);assert.match(render("-1.2"),/data-tone="negative">-1\.20%/);
 assert.match(render("0"),/data-tone="neutral">0\.00%/);assert.match(render("-0.001"),/data-tone="neutral">0\.00%/);
 assert.match(render(null),/market-change-unavailable" data-tone="neutral">—/);
});
