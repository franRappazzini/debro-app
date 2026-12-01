// Run against the isolated synthetic server from check-auth-http.mjs --serve-browser.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { setTimeout as pause } from "node:timers/promises";
const page = process.argv[2]; assert.ok(page);
const dir = "docs/evidence/asset-detail-redesign"; mkdirSync(dir, { recursive: true });
function run(command, args = []) { const r = JSON.parse(execFileSync(process.env.ORCA_CLI_COMMAND || "orca", [command, "--page", page, ...args, "--json"], { encoding:"utf8", maxBuffer:2_000_000 })); assert.ok(r.ok, JSON.stringify(r)); return r.result; }
function act(expression) { return run("eval", ["--expression", expression]); }
function read(expression) { return JSON.parse(act(`JSON.stringify(${expression})`).result); }
function capture(name) { copyFileSync(run("full-screenshot").path, `${dir}/${name}.png`); }
function captureViewport(name) { copyFileSync(run("screenshot").path, `${dir}/${name}.png`); }
async function until(expression) { for (let i=0; i<80; i++) { if (read(expression)) return; await pause(250); } throw new Error(`Timed out: ${expression}`); }
const cookie = readFileSync("/tmp/debro-xstocks-browser-cookie.txt", "utf8").split(";")[0].slice("privy-token=".length);
run("cookie", ["set", "--name", "privy-token", "--value", cookie, "--domain", "127.0.0.1", "--path", "/"]);
run("goto", ["--url", "http://127.0.0.1:3199/design-preview/assets/aaplx"]);
run("wait", ["--selector", ".detail-research"]);
const results = [];
for (const width of [1440,1024,390,320]) {
  run("viewport", ["--width", String(width), "--height", "900", ...(width < 500 ? ["--mobile"] : [])]);
  assert.equal(read("document.documentElement.scrollWidth > innerWidth"), false);
  const order = read("[...document.querySelectorAll('.detail-research,.ds-ticket,.detail-market,.detail-activity')].map(e=>({name:e.className,top:e.getBoundingClientRect().top}))");
  assert.deepEqual(order.map(item => item.name.includes('detail-research') ? 'research' : item.name.includes('ds-ticket') ? 'ticket' : item.name.includes('detail-market') ? 'market' : 'activity'), ['research', 'ticket', 'market', 'activity']);
  const stacked = read("getComputedStyle(document.querySelector('.detail-side-column')).display==='contents'");
  if (stacked) assert.ok(order[0].top < order[1].top && order[1].top < order[2].top && order[2].top < order[3].top);
  const focusOrder = read("[...document.querySelectorAll('main button:not(:disabled), main a[href]')].filter(e=>e.tabIndex===0 && e.getClientRects().length).map(e=>e.getAttribute('aria-label')||e.textContent.trim())");
  assert.ok(focusOrder.indexOf('Chart') < focusOrder.indexOf('Buy') && focusOrder.indexOf('Buy') < focusOrder.indexOf('Balances'));
  capture(`chart-${width}`); results.push({width, noOverflow:true, order});
}
run("viewport", ["--width", "390", "--height", "900", "--mobile"]);
act("[...document.querySelectorAll('[role=radio]')].find(e=>e.textContent==='Underlying').click()");
await until("document.querySelector('.detail-chart').textContent.includes('NASDAQ:AAPL')");
assert.ok(read("document.querySelectorAll('.broker-widgetHost script').length <= 1 && document.querySelectorAll('.broker-widgetHost iframe').length <= 1"));
act(`(()=>{const original=document.createElement.bind(document);document.createElement=function(tag,...args){const node=original(tag,...args);if(tag==='script'){document.createElement=original;const descriptor=Object.getOwnPropertyDescriptor(HTMLScriptElement.prototype,'src');Object.defineProperty(node,'src',{get(){return descriptor.get.call(this)},set(value){descriptor.set.call(this,value.includes('embed-widget-advanced-chart')?'/missing-chart-test.js':value)}})}return node};[...document.querySelectorAll('[role=radio]')].find(e=>e.textContent==='xStock').click()})()`);
await until("document.querySelector('.broker-chartState')?.textContent.includes('Chart could not be loaded.')");
capture("chart-error-390");
act("document.querySelector('.broker-chartState button').click()");
await until("!!document.querySelector('.broker-widgetHost iframe') || !!document.querySelector('.broker-widgetHost script')");
act("document.querySelector('[role=tab][aria-controls*=panel-1]').click()");
assert.ok(read("document.querySelector('[role=tabpanel]:not([hidden])').textContent.includes('About Apple xStock')"));
assert.equal(read("document.querySelectorAll('.broker-widgetHost iframe, .broker-widgetHost script').length"), 0);
capture("about-390");
act("[...document.querySelectorAll('[role=radio]')].find(e=>e.textContent==='Sell').click();[...document.querySelectorAll('[role=radio]')].find(e=>e.textContent==='Units').click()");
assert.equal(read("document.querySelector('.ds-ticket__amount').textContent"), "AAPLx0"); capture("sell-units-390");
act("document.querySelector('.ds-ticket').scrollIntoView({block:'center'})"); captureViewport("sell-ticket-390");
for (const [name, text] of [["Positions", "You do not hold this asset."], ["Open orders", "Open orders are not available yet."], ["Order history", "Order history is not available yet."], ["Trade history", "Trade history is not available yet."]]) {
  act(`[...document.querySelectorAll('[role=tab]')].find(e=>e.textContent===${JSON.stringify(name)}).click()`);
  assert.ok(read(`document.querySelector('.detail-activity [role=tabpanel]:not([hidden])').textContent.includes(${JSON.stringify(text)})`));
  await until(`(()=>{const t=[...document.querySelectorAll('.detail-activity [role=tab]')].find(e=>e.textContent===${JSON.stringify(name)}).getBoundingClientRect();const s=document.querySelector('.detail-activity [role=tablist]').getBoundingClientRect();return t.left>=s.left-1&&t.right<=s.right+1})()`);
  capture(`${name.toLowerCase().replaceAll(' ', '-')}-390`);
}
const ids = read("[...document.querySelectorAll('[role=tab], [role=tabpanel]')].map(e=>e.id)"); assert.equal(new Set(ids).size, ids.length);
assert.equal(read("[...document.querySelectorAll('.ds-ticket .ds-chip, .ds-ticket .ds-button')].every(e=>e.disabled)"), true);
act("document.querySelector('[role=tablist] [role=tab]').focus();document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'End',bubbles:true}))");
assert.equal(read("document.activeElement.textContent"), "About");
act("document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Home',bubbles:true}))");
assert.equal(read("document.activeElement.textContent"), "Chart");
act("document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}))");
assert.equal(read("document.activeElement.textContent"), "About");
act("document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowLeft',bubbles:true}))");
assert.equal(read("document.activeElement.textContent"), "Chart");
// Isolated browser-only positive holding. The application's production paths are unchanged.
act("[...document.querySelectorAll('[role=tab]')].find(e=>e.textContent==='Balances').click()");
await act(`(async()=>{const real=window.fetch.bind(window);const catalog=await (await real('/api/assets/catalog')).json();const asset=catalog.assets.find(a=>a.ticker==='AAPLx');window.__assetFixtureFetch=real;window.__fixtureMode='positive';window.fetch=(input,options)=>{if(!String(input).includes('/api/portfolio'))return real(input,options);if(window.__fixtureMode==='failure')return Promise.reject(new Error('isolated failure'));return Promise.resolve(new Response(JSON.stringify({walletCount:window.__fixtureMode==='noWallet'?0:1,positions:window.__fixtureMode==='noWallet'?[]:[{asset,rawAmount:'123456789',baseAmount:'1.23456789',uiAmount:'1.23456789',scaled:false}],fetchedAt:Date.now()-(window.__fixtureMode==='stale'?61000:0),cluster:'devnet',status:'fresh'}),{headers:{'Content-Type':'application/json'}}))};document.querySelector('.detail-link').click()})()`);
await until("location.pathname==='/design-preview/portfolio' && !!document.querySelector('.broker-refresh')");
act("document.querySelector('.broker-refresh').click()");
await until("document.querySelector('main').textContent.includes('1.23456789')");
run("back");
await until("!!document.querySelector('.detail-activity') && document.querySelector('.detail-activity').textContent.includes('1.23456789')");
capture("balances-populated-390");
act("[...document.querySelectorAll('[role=tab]')].find(e=>e.textContent==='Positions').click()");
assert.ok(read("document.querySelector('.detail-activity').textContent.includes('1.23456789')"));
capture("positions-populated-390");
// Refetch through the existing Portfolio control to exercise the shared cache.
act("[...document.querySelectorAll('[role=tab]')].find(e=>e.textContent==='Balances').click();window.__fixtureMode='stale'");
await until("!!document.querySelector('.detail-link')"); act("document.querySelector('.detail-link').click()");
await until("location.pathname==='/design-preview/portfolio' && !!document.querySelector('.broker-refresh')"); act("document.querySelector('.broker-refresh').click()");
await until("document.querySelector('main').textContent.includes('Stale portfolio')"); run("back");
await until("document.querySelector('.detail-activity')?.textContent.includes('Showing older holdings.')"); capture("stale-holdings-390");
act("window.__fixtureMode='noWallet';document.querySelector('.detail-activity .ds-state__action button').click()");
await until("document.querySelector('.detail-activity')?.textContent.includes('Wallet unavailable.')"); capture("no-wallet-390");
act("window.__fixtureMode='failure';document.querySelector('a[href=\"/design-preview/portfolio\"]').click()");
await until("location.pathname==='/design-preview/portfolio' && !!document.querySelector('.broker-refresh')"); act("document.querySelector('.broker-refresh').click()");
await until("document.querySelector('main').textContent.includes('Portfolio unavailable.') || document.querySelector('main').textContent.includes('Stale portfolio')");
run("back");
await until("!!document.querySelector('.detail-activity') && (document.querySelector('.detail-activity').textContent.includes('Holdings unavailable.') || document.querySelector('.detail-activity').textContent.includes('Showing older holdings.'))");
const retrievalUnavailable = read("document.querySelector('.detail-activity').textContent.includes('Holdings unavailable.')");
capture("retrieval-failure-390");
act("window.fetch=window.__assetFixtureFetch;delete window.__assetFixtureFetch;delete window.__fixtureMode");
run("goto", ["--url", "http://127.0.0.1:3199/design-preview/assets/test27p"]);
await until("document.querySelector('.detail-chart')?.textContent.includes('Chart unavailable.')"); capture("missing-chart-mapping-390");
act("[...document.querySelectorAll('[role=tab]')].find(e=>e.textContent==='Positions').click()");
await until("document.querySelector('.detail-activity')?.textContent.includes('Holdings unavailable.')");
assert.equal(read("document.querySelector('.detail-activity').textContent.includes('You do not hold this asset.')"), false); capture("unverified-positions-390");
writeFileSync(`${dir}/browser-checks.json`, JSON.stringify({results, tabIdsUnique:true, keyboardEnd:true, pointerSelectedVisible:true, disabledExecution:true, chartUnmounted:true, sourceSwitch:true, scriptFailureAndRetry:true, positiveHoldingsFixture:true, staleHoldingsFixture:true, noWalletFixture:true, retrievalUnavailable, missingMapping:true, unverifiedPositionUnavailable:true, syntheticFixture:true}, null, 2) + "\n");
console.log("Asset detail browser checks passed.");
