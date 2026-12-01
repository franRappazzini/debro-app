// Local-only synthetic integration: chart host localhost:4201, app 127.0.0.1:3199.
import { execFileSync } from "node:child_process";
import { readFileSync, copyFileSync } from "node:fs";
import { setTimeout as pause } from "node:timers/promises";
import assert from "node:assert/strict";
const page = process.argv[2]; assert.ok(page);
const dir = "docs/evidence/asset-detail-redesign";
function run(cmd, args = []) { let raw; try { raw = execFileSync("orca", [cmd, "--page", page, ...args, "--json"], { encoding: "utf8" }); } catch { throw Error(`Orca ${cmd} failed`); } const response = JSON.parse(raw); assert.ok(response.ok, JSON.stringify(response.error)); return response.result; }
function act(source) { return run("eval", ["--expression", source]); }
function read(source) { return JSON.parse(act(`JSON.stringify(${source})`).result); }
async function until(source) { for (let i=0; i<100; i++) { if (read(source)) return; await pause(200); } throw Error(`Timed out: ${source}`); }
function shot(name) { copyFileSync(run("screenshot").path, `${dir}/${name}.png`); }
async function freshen() {
  act("document.querySelector('.detail-identity .ds-icon-button').click()");
  await until("!document.querySelector('.detail-research .ds-state') && document.querySelector('.detail-identity .ds-icon-button').getAttribute('aria-busy')!=='true'");
}
const cookie = readFileSync("/tmp/debro-xstocks-browser-cookie.txt", "utf8").split(";")[0].slice("privy-token=".length);
run("cookie", ["set", "--name", "privy-token", "--value", cookie, "--domain", "127.0.0.1", "--path", "/"]);
run("goto", ["--url", "http://127.0.0.1:3199/design-preview/assets/aaplx"]);
run("wait", ["--selector", ".detail-research"]);
run("viewport", ["--width", "1440", "--height", "900"]);
await until("!!document.querySelector('.broker-widgetHost iframe')");
// The route skeleton also uses .broker-chartFrame; anchor on the real panel.
await until("document.querySelector('.broker-widgetHost')?.closest('.broker-chartFrame')?.getAttribute('aria-busy')==='false'");
assert.equal(read("document.querySelector('.broker-widgetHost iframe').contentDocument===null"), true);
assert.equal(read("document.querySelector('.broker-widgetHost iframe').getAttribute('sandbox')"), "allow-scripts allow-same-origin");
assert.equal(read("[...document.scripts].some(s=>s.src.includes('tradingview'))"), false);
assert.ok(read("document.querySelector('.broker-widgetHost iframe').src.includes('KRAKEN%3AAAPLXUSD')"));
// Registration only removes the placeholder; allow time for a separate visual inspection.
await pause(8000);
await freshen(); shot("isolated-chart-desktop-local");
act("window.__frameBefore=document.querySelector('.broker-widgetHost iframe');window.__chartAcks=[];window.addEventListener('message',event=>{if(event.origin==='http://localhost:4201'&&event.data?.type==='chart-configured')window.__chartAcks.push(event.data.symbol)})");
act("[...document.querySelectorAll('[role=radio]')].find(e=>e.textContent==='Underlying').click()");
await until("window.__chartAcks.includes('NASDAQ:AAPL')");
await freshen();
assert.equal(read("document.querySelectorAll('.broker-widgetHost iframe').length"), 1);
assert.equal(read("document.querySelector('.broker-widgetHost iframe')===window.__frameBefore"), true);
for (const height of [900,768,600,480]) {
  run("viewport", ["--width", "1440", "--height", String(height)]);
  await until(`document.querySelector('.detail-side-column').dataset.sticky===${JSON.stringify(height===480?'none':height===600?'ticket':'column')}`);
  act("document.querySelector('.detail-activity').style.minHeight='800px';document.querySelector('.detail-activity').scrollIntoView({block:'center'})");
  if(height>480) { const top=read("document.querySelector('.ds-ticket').getBoundingClientRect().top"); assert.ok(Math.abs(top-68)<2, `ticket top ${top} at ${height}`); }
  if(height===600) { assert.ok(read("document.querySelector('.detail-market').scrollHeight>document.querySelector('.detail-market').clientHeight")); assert.equal(read("getComputedStyle(document.querySelector('.detail-market')).overflowY"),"auto"); act("document.querySelector('.detail-market').scrollTop=1000"); assert.ok(read("document.querySelector('.detail-market').scrollTop>0")); shot("isolated-sticky-600-local"); }
  if(height===900 || height===768) shot(`isolated-sticky-${height}-local`);
  if(height===480) { assert.equal(read("getComputedStyle(document.querySelector('.ds-ticket')).position"),"static"); act("document.querySelector('.ds-ticket').scrollIntoView({block:'center'})"); await pause(600); shot("isolated-sticky-480-local"); }
}
act("document.querySelector('.detail-activity').style.minHeight=''");
run("viewport", ["--width", "390", "--height", "844"]);
await until("window.__chartAcks.filter(symbol=>symbol==='NASDAQ:AAPL').length>=2");
// The provider paints asynchronously after the compact config; the local CSP
// blocks its inline styles, so allow extra settle time before capture.
await pause(15000);
await freshen();
act("document.querySelector('.detail-chart').scrollIntoView({block:'center'})");shot("isolated-chart-390-local");
run("viewport", ["--width", "320", "--height", "844"]);assert.equal(read("document.documentElement.scrollWidth>innerWidth"), false);act("document.querySelector('.detail-chart').scrollIntoView({block:'center'})");shot("isolated-chart-320-local");
act("[...document.querySelectorAll('[role=tab]')].find(e=>e.textContent==='About').click()");
await until("!document.querySelector('.broker-widgetHost iframe')");
run("viewport", ["--width", "1440", "--height", "900"]);run("viewport", ["--width", "390", "--height", "844"]);
act("[...document.querySelectorAll('.detail-activity [role=tab]')].find(e=>e.textContent==='Open orders').click()");
await until("document.querySelector('.detail-activity [role=tabpanel]:not([hidden])')?.textContent.includes('Open orders are not available yet.')");
await freshen();
act("document.querySelector('.detail-activity').scrollIntoView({block:'center'})");shot("isolated-open-orders-390-local");
// The Web Component's documented attributes must actually apply: 12-month range,
// daily candlesticks, desktop drawing tools and no symbol-change affordance.
for (const compact of [0, 1]) {
  const id = crypto.randomUUID();
  run("goto", ["--url", `http://localhost:4201/?id=${id}&symbol=KRAKEN%3AAAPLXUSD&theme=light&compact=${compact}`]);
  await until("customElements.get('tv-advanced-chart') && document.querySelector('tv-advanced-chart')?.timeFrame==='12M'");
  const applied = read("(()=>{const e=document.querySelector('tv-advanced-chart');return {timeFrame:e.timeFrame,chartType:e.chartType,interval:e.interval,showDrawingToolbar:e.showDrawingToolbar,showDateRanges:e.showDateRanges,allowSymbolChange:e.allowSymbolChange}})()");
  assert.equal(applied.timeFrame, "12M"); assert.equal(applied.chartType, "candles"); assert.equal(applied.interval, "1D");
  assert.equal(applied.showDrawingToolbar, compact === 1 ? false : true); assert.equal(applied.showDateRanges, true); assert.equal(applied.allowSymbolChange, false);
}
run("cookie", ["delete", "--name", "privy-token", "--url", "http://127.0.0.1:3199"]);
console.log("Local isolated chart registration, origin boundary, source switching, cleanup, sticky checks and documented chart configuration passed.");
