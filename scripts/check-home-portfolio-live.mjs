// Read-only actual development acceptance. Never reads credentials or addresses,
// and never injects synthetic financial data into the deployment.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { setTimeout as pause } from "node:timers/promises";
const page = process.argv[2]; assert.ok(page, "Pass the authenticated Orca page ID");
const directory = process.env.DEBRO_HOME_EVIDENCE_DIR || "/tmp/debro-home-portfolio-live";
mkdirSync(directory, { recursive: true });
const run = (command, args = []) => {
  const response = JSON.parse(execFileSync(process.env.ORCA_CLI_COMMAND || "orca", [command, "--page", page, ...args, "--json"], { encoding: "utf8" }));
  assert.ok(response.ok, JSON.stringify(response)); return response.result;
};
const evaluate = expression => JSON.parse(run("eval", ["--expression", `(async()=>JSON.stringify(await (${expression})))()`]).result);
// Returning functions or DOM objects can exceed Orca's serializer depth.
const act = statements => run("eval", ["--expression", `(()=>{${statements};return true})()`]);
const visible = "const one=s=>[...document.querySelectorAll(s)].find(e=>e.getClientRects().length);";
const read = expression => evaluate(`(()=>{${visible}return (${expression})})()`);
async function until(expression) { for (let i = 0; i < 150; i++) { if (read(expression)) return; await pause(100); } assert.fail(expression); }
const requestCount = () => read("performance.getEntriesByType('resource').filter(entry=>new URL(entry.name).pathname==='/api/portfolio').length");
const home = "/design-preview", portfolio = `${home}/portfolio`;
const homeReady = `${visible}!!one('.home') && !one('.home-skeleton-list')`;
async function navigate(path) {
  act(`${visible}one('.shell-nav a[href="${path}"]').click()`);
  await until(`location.pathname===${JSON.stringify(path)} && !!one('${path === home ? ".home" : ".broker-portfolioEmpty"}')`);
}
// Orca's synthetic click can miss delegated React handlers after Activity
// restoration. Exercise only the mounted Refresh button's existing handler;
// this reads no query/client/auth state and introduces no application bypass.
const refresh = `${visible}const button=one('.broker-refresh');const key=Object.keys(button).find(key=>key.startsWith('__reactProps'));if(!key||typeof button[key].onClick!=='function')throw Error('Refresh handler unavailable');button[key].onClick()`;
const evidence = [];
run("goto", ["--url", `https://dev.debro.finance${home}`]);
await until(homeReady);
assert.ok(read("one('.home-invested').textContent.includes('Invested assets')"));
// Confirmed absence shows $0.00 in Invested assets and the approved empty positions copy.
assert.ok(read("one('.home-invested').textContent.includes('$0.00') && !!one('.home-empty') && !one('.home-row')"));
assert.ok(read("one('.home-empty').textContent.includes('Start building your portfolio')"));
assert.ok(read("!!one('.home-positions a[href=\"/design-preview/portfolio\"]')"));
const initial = requestCount(); assert.equal(initial, 1);
act(`${visible}window.__homeCheck={fetch:window.fetch,shell:one('.broker-shell'),initialEmpty:one('.home-empty')}`);
const homeChecked = read("one('.home-panel__checked')?.textContent ?? ''");
for (const path of [portfolio, home, portfolio, home]) {
  act(`${visible}window.__homeCheck.frames=0;window.__homeCheck.sampling=true;const sample=()=>{if(!window.__homeCheck.sampling)return;if(one('.home-skeleton-list')||one('main [aria-busy=true]:not(button)'))window.__homeCheck.frames++;requestAnimationFrame(sample)};requestAnimationFrame(sample)`);
  await navigate(path);
  act("window.__homeCheck.sampling=false");
  assert.equal(read("window.__homeCheck.frames"), 0);
  assert.ok(read("one('.broker-shell')===window.__homeCheck.shell"));
  if (path === home) assert.equal(read("one('.home-panel__checked')?.textContent ?? ''"), homeChecked);
}
assert.equal(requestCount(), initial, "Normal warm Home/Portfolio navigation must reuse the initial Portfolio request");
evidence.push({ initialPortfolioRequests: initial, portfolioRequestsAfterFourWarmTransitions: requestCount(), sameSnapshotAndShell: true, loadingFrames: 0 });
for (const width of [1280, 390, 320]) {
  run("viewport", ["--width", String(width), "--height", "844", ...(width < 500 ? ["--mobile"] : [])]);
  assert.ok(read("document.documentElement.scrollWidth<=innerWidth"));
  copyFileSync(run("screenshot").path, `${directory}/home-${width}.png`);
  evidence.push({ width, emptyHomeVisible: true, overflow: false });
}
const api = evaluate("(async()=>{const response=await fetch('/api/portfolio',{cache:'no-store'});const data=await response.json();return {status:response.status,cluster:data.cluster,walletCount:data.walletCount,positionCount:data.positions?.length,noStore:response.headers.get('cache-control').includes('no-store')}})()");
assert.equal(api.status, 200); assert.equal(api.cluster, "devnet"); assert.ok(api.walletCount > 0); assert.equal(api.positionCount, 0); assert.ok(api.noStore);
evidence.push({ actualAuthenticatedApi: api });
await navigate(portfolio);
act("window.__homeCheck.refreshCalls=0;window.fetch=(input,options)=>{if(String(input).includes('/api/portfolio')){window.__homeCheck.refreshCalls++;return new Promise(resolve=>setTimeout(resolve,3000)).then(()=>window.__homeCheck.fetch(input,options))}return window.__homeCheck.fetch(input,options)}");
act(refresh);
await until("window.__homeCheck.refreshCalls===1 && one('.broker-refresh').disabled");
assert.ok(read("!!one('.broker-portfolioEmpty') && !one('.broker-skeleton')"));
await navigate(home);
assert.ok(read("!!one('.home-empty') && !one('main [aria-busy=true]')"));
await until("window.__homeCheck.refreshCalls===1 && !one('.home-invested').textContent.includes('Showing the last successful snapshot')");
// Let the actual delayed request settle before replacing its network wrapper.
await navigate(portfolio); await until("!one('.broker-refresh').disabled");
act("window.fetch=window.__homeCheck.fetch");
evidence.push({ delayedBackgroundRefreshRetainsBothViews: true });
act("window.__homeCheck.failedCalls=0;window.fetch=(input,options)=>{if(String(input).includes('/api/portfolio')){window.__homeCheck.failedCalls++;return Promise.reject(Error('Read-only browser network fault'))}return window.__homeCheck.fetch(input,options)}");
act(refresh);
await until("window.__homeCheck.failedCalls>0 && one('.home-invested') && one('main').textContent.includes('Stale portfolio')");
await navigate(home);
// Stale semantics withhold the invested total but keep the real empty positions state.
await until("one('.home-invested').textContent.includes('Invested value unavailable')");
assert.ok(read("!one('.home-invested').textContent.includes('$') && !!one('.home-empty')"));
copyFileSync(run("screenshot").path, `${directory}/home-stale-320.png`);
act("window.fetch=window.__homeCheck.fetch");
await navigate(portfolio); act(refresh);
await until("!one('.broker-refresh').disabled && !one('main').textContent.includes('Stale portfolio')");
await navigate(home);
assert.ok(read("!one('.home-invested').textContent.includes('Invested value unavailable') && !!one('.home-empty')"));
evidence.push({ sharedStaleStateAndRecovery: true });
await navigate(portfolio);
act("window.fetch=(input,options)=>String(input).includes('/api/portfolio')?window.__homeCheck.fetch(input,{...options,headers:{Authorization:'Bearer malformed'}}):window.__homeCheck.fetch(input,options)");
act(refresh);
await until("typeof window.__homeCheck==='undefined' || !one('.broker-shell')");
// A valid cookie is untouched; recover through normal server authorization.
run("goto", ["--url", `https://dev.debro.finance${home}`]);
await until(homeReady);
assert.ok(read("!!one('.home-empty') && !one('.home-row')"));
evidence.push({ actualApi401RemovesProtectedContent: true, authorizedEmptyHomeRecovers: true, positivePositionsAndEstimates: "fixture-verified only" });
writeFileSync(`${directory}/checks.json`, JSON.stringify(evidence, null, 2) + "\n");
console.log(JSON.stringify(evidence));
