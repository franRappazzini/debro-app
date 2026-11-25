// Actual development deployment only. Reads no cookies, storage, tokens or wallet addresses.
// Fault injection affects requests only; no synthetic holdings ever enter the deployed UI.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { setTimeout as pause } from "node:timers/promises";
const page = process.argv[2]; assert.ok(page, "Pass the authenticated Orca browser page ID");
const run = (command, args = []) => {
  const result = JSON.parse(execFileSync(process.env.ORCA_CLI_COMMAND || "orca", [command, "--page", page, ...args, "--json"], { encoding: "utf8" }));
  assert.ok(result.ok, JSON.stringify(result)); return result.result;
};
const evaluate = expression => JSON.parse(run("eval", ["--expression", `(async()=>JSON.stringify(await (${expression})))()`]).result);
const act = expression => run("eval", ["--expression", expression]);
const visible = "const one=s=>[...document.querySelectorAll(s)].find(e=>e.getClientRects().length);";
const read = expression => evaluate(`(()=>{${visible}return (${expression})})()`);
async function until(expression) { for (let i = 0; i < 150; i++) { if (read(expression)) return; await pause(100); } assert.fail(expression); }
const directory = process.env.DEBRO_PORTFOLIO_EVIDENCE_DIR || "/tmp/debro-portfolio-live";
mkdirSync(directory, { recursive: true });
const evidence = [];
run("goto", ["--url", "https://dev.debro.finance/design-preview/portfolio"]);
await until("!!one('.broker-portfolioEmpty')");
const api = evaluate("(async()=>{const response=await fetch('/api/portfolio',{cache:'no-store'});const data=await response.json();return {status:response.status,cluster:data.cluster,walletCount:data.walletCount,positionCount:data.positions?.length,cacheControl:response.headers.get('cache-control')}})()");
assert.equal(api.status, 200); assert.equal(api.cluster, "devnet"); assert.ok(api.walletCount > 0); assert.equal(api.positionCount, 0);
assert.match(api.cacheControl, /private, no-store/u); evidence.push({ authenticatedApi: api });
assert.equal(read("one('main').querySelectorAll('tbody tr').length"), 0);
assert.ok(read("one('main').textContent.includes('No xStock holdings yet') && !one('main').textContent.includes('Demo holdings')"));
for (const width of [1280, 390, 320]) {
  run("viewport", ["--width", String(width), "--height", "844", ...(width < 500 ? ["--mobile"] : [])]);
  assert.ok(read("document.documentElement.scrollWidth<=innerWidth"));
  copyFileSync(run("screenshot").path, `${directory}/empty-${width}.png`);
  evidence.push({ width, emptyVisible: true, overflow: false });
}
act(`(()=>{${visible}window.__portfolioCheck={fetch:window.fetch,empty:one('.broker-portfolioEmpty'),shell:one('.broker-shell')};window.fetch=async(...args)=>{if(String(args[0]).includes('/api/portfolio'))await new Promise(resolve=>setTimeout(resolve,1500));return window.__portfolioCheck.fetch(...args)};one('.broker-refresh').click()})()`);
assert.ok(read("one('.broker-portfolioEmpty')===window.__portfolioCheck.empty && one('.broker-shell')===window.__portfolioCheck.shell && !one('.broker-skeleton')"));
await until("!one('.broker-refresh').disabled");
act("window.fetch=window.__portfolioCheck.fetch");
evidence.push({ backgroundRefreshRetainsEmptyAndShell: true });
for (const path of ["/design-preview", "/design-preview/discover", "/design-preview/portfolio", "/design-preview/discover", "/design-preview/portfolio"]) {
  act(`(()=>{${visible}window.__portfolioCheck.busyFrames=0;window.__portfolioCheck.sampling=true;const sample=()=>{if(!window.__portfolioCheck.sampling)return;if(one('.broker-skeleton')||one('main [aria-busy=true]'))window.__portfolioCheck.busyFrames++;requestAnimationFrame(sample)};requestAnimationFrame(sample)})()`);
  act(`(()=>{${visible}one('.broker-nav a[href="${path}"]').click()})()`);
  await until(`location.pathname===${JSON.stringify(path)} && !!one('main') && !one('main [aria-busy=true]') && !one('.broker-skeleton')`);
  if (path.endsWith("portfolio")) assert.ok(read("!!one('.broker-portfolioEmpty')"));
  assert.ok(read("one('.broker-shell')===window.__portfolioCheck.shell"));
  act("window.__portfolioCheck.sampling=false");
  if (path.endsWith("portfolio")) assert.equal(read("window.__portfolioCheck.busyFrames"), 0, "Warm Portfolio navigation must not flash loading/skeletons");
}
evidence.push({ repeatedNavigationRetainsShellAndWarmPortfolio: true });
// Real data is retained and explicitly labeled stale when a refresh is unavailable.
act(`(()=>{${visible}window.fetch=(...args)=>String(args[0]).includes('/api/portfolio')?Promise.reject(new Error('browser offline test')):window.__portfolioCheck.fetch(...args);one('.broker-refresh').click()})()`);
await until("one('main').textContent.includes('Stale portfolio')");
assert.ok(read("!!one('.broker-portfolioEmpty') && !one('.broker-skeleton')"));
copyFileSync(run("screenshot").path, `${directory}/stale-320.png`);
act("window.fetch=window.__portfolioCheck.fetch");
act(`(()=>{${visible}one('.broker-refresh').click()})()`);
await until("!one('.broker-refresh').disabled && !one('main').textContent.includes('Stale portfolio')");
evidence.push({ failedRefreshRetainsStaleSnapshot: true, successfulRefreshRecovers: true });
const invalid = evaluate("(async()=>{const response=await fetch('/api/portfolio',{headers:{Authorization:'Bearer malformed'},cache:'no-store'});return {status:response.status,noStore:response.headers.get('cache-control').includes('no-store')}})()");
assert.equal(invalid.status, 401); assert.equal(invalid.noStore, true);
evidence.push({ actualMalformedSessionRejected: true, positiveBalances: "fixture-verified only", scaledHoldings: "fixture-verified only" });
// Make the query receive an actual API 401 using a malformed bearer. The real
// valid cookie is untouched. Recovery must create a new authorized document,
// disposing the previous session-owned cache instead of retaining its content.
act(`(()=>{${visible}window.fetch=(input,options)=>String(input).includes('/api/portfolio')?window.__portfolioCheck.fetch(input,{...options,headers:{Authorization:'Bearer malformed'}}):window.__portfolioCheck.fetch(input,options);one('.broker-refresh').click()})()`);
await until("typeof window.__portfolioCheck==='undefined' && !!one('.broker-shell')");
await until("!!one('.broker-portfolioEmpty')");
assert.equal(read("one('main').querySelectorAll('tbody tr').length"), 0);
evidence.push({ actualQuery401DisposesDocumentAndRecoversAuthorizedEmptyState: true });
writeFileSync(`${directory}/checks.json`, JSON.stringify(evidence, null, 2) + "\n");
console.log(JSON.stringify(evidence));
