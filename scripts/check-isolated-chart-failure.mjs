// Local synthetic app with the isolated chart host initially stopped.
import { execFileSync, spawn } from "node:child_process";
import { copyFileSync, readFileSync } from "node:fs";
import { setTimeout as pause } from "node:timers/promises";
import assert from "node:assert/strict";
const page = process.argv[2]; assert.ok(page);
const directory = "docs/evidence/asset-detail-redesign";
function run(cmd, args=[]) { let raw; try { raw=execFileSync("orca",[cmd,"--page",page,...args,"--json"],{encoding:"utf8"}); } catch { throw Error(`Orca ${cmd} failed`); } const result=JSON.parse(raw); assert.ok(result.ok, JSON.stringify(result.error)); return result.result; }
function act(s) { return run("eval",["--expression",s]); }
function read(s) { return JSON.parse(act(`JSON.stringify(${s})`).result); }
async function until(s) { for(let i=0;i<160;i++){if(read(s))return;await pause(200)}throw Error(`Timed out: ${s}`); }
function shot(name) { copyFileSync(run("screenshot").path,`${directory}/${name}.png`); }
const cookie=readFileSync("/tmp/debro-xstocks-browser-cookie.txt","utf8").split(";")[0].slice("privy-token=".length);
run("cookie",["set","--name","privy-token","--value",cookie,"--domain","127.0.0.1","--path","/"]);
let server;
try {
  run("goto",["--url","http://127.0.0.1:3199/design-preview/assets/aaplx"]); run("wait",["--selector",".detail-research"]); run("viewport",["--width","390","--height","844"]);
  await until("document.querySelector('.broker-chartState')?.textContent.includes('Chart could not be loaded.')");
  act("document.querySelector('.broker-chartState').scrollIntoView({block:'center'})"); shot("isolated-chart-error-390-local");
  server=spawn(process.execPath,["scripts/serve-isolated-chart.mjs"],{stdio:"ignore"});
  let ready=false; for(let i=0;i<50;i++){try{ready=(await fetch("http://localhost:4201/")).ok}catch{}if(ready)break;await pause(100)} assert.ok(ready);
  act("document.querySelector('.broker-chartState button').click()"); await until("document.querySelector('.broker-chartFrame')?.getAttribute('aria-busy')==='false' && !!document.querySelector('.broker-widgetHost iframe')");
  await pause(8000); shot("isolated-chart-retry-390-local");
  console.log("Chart host failure and retry passed locally; registration alone is not market-data verification.");
} finally { server?.kill("SIGTERM"); run("cookie",["delete","--name","privy-token","--url","http://127.0.0.1:3199"]); }
