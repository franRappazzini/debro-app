// Real development session only. Never reads cookies, storage, tokens or account identifiers.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, writeFileSync } from 'node:fs';
import { setTimeout as pause } from 'node:timers/promises';
const [page] = process.argv.slice(2);
const run=(cmd,args=[])=>{const r=JSON.parse(execFileSync(process.env.ORCA_CLI_COMMAND||'orca',[cmd,'--page',page,...args,'--json'],{encoding:'utf8'})); assert.ok(r.ok,JSON.stringify(r));return r.result;};
const evaluate=expression=>JSON.parse(run('eval',['--expression',`(async()=>JSON.stringify(await (${expression})))()`]).result);
const act=expression=>run('eval',['--expression',expression]);
const visible="const one=s=>[...document.querySelectorAll(s)].find(e=>e.getClientRects().length);";
const read=expression=>evaluate(`(()=>{${visible}return (${expression})})()`);
async function until(expression){for(let i=0;i<100;i++){if(read(expression))return;await pause(100);}assert.fail(expression);}
const evidence=[];
run('goto',['--url','https://dev.debro.finance/design-preview/discover']);
await until("!!one('tbody tr') && !one('.broker-skeleton')");
assert.equal(read("performance.getEntriesByType('resource').filter(r=>new URL(r.name).pathname==='/api/assets/catalog').length"),1);
evidence.push({initialCatalogRequests:1});
// Pin real DOM nodes; a delayed catalog refresh must retain the same UI.
act(`(()=>{${visible}window.__sharedEvidence={main:one('main'),shell:one('.broker-shell'),fetch:window.fetch};window.fetch=async (...args)=>{if(String(args[0]).includes('/api/assets/catalog'))await new Promise(r=>setTimeout(r,1500));return window.__sharedEvidence.fetch(...args)};one('.broker-refresh').click();})()`);
assert.ok(read("one('main')===window.__sharedEvidence.main && one('.broker-shell')===window.__sharedEvidence.shell && !!one('tbody tr') && !one('.broker-skeleton')"));
await until("!one('.broker-refresh').disabled");
act('window.fetch=window.__sharedEvidence.fetch');
evidence.push({backgroundRevalidationRetainsDom:true});
// Preserve query/filter state and scroll through the existing App Router history.
const refs=run('snapshot',['--interactive']).refs;
const search=Object.entries(refs).find(([,r])=>r.role==='searchbox'&&r.name==='Search this table');assert.ok(search);
run('fill',['--element',`@${search[0]}`,'--value','AAPL']);
await until("one('tbody').textContent.includes('AAPLx') && one('#discover-search').value==='AAPL'");
act(`(()=>{${visible}one('tbody a').click()})()`);
await until("!!one('.broker-detailIdentity')");
assert.ok(read("one('main').textContent.includes('Verified on Devnet')"));
assert.ok(read("[...document.querySelectorAll('.broker-tradeActions button')].filter(e=>e.getClientRects().length).every(b=>b.disabled)"));
act('history.back()');await until("!!one('#discover-search') && one('#discover-search').value==='AAPL'");
evidence.push({filterAndHistoryRetained:true,verifiedDevnetDetail:true,executionDisabled:true});
for(const width of [1280,390,320]){
 run('viewport',['--width',String(width),'--height','844',...(width<500?['--mobile']:[])]);
 assert.ok(read('document.documentElement.scrollWidth<=innerWidth'));
 assert.ok(read("!!one('.broker-nav')"));
 copyFileSync(run('screenshot').path,`docs/evidence/shared-data/live-discover-${width}.png`);
 evidence.push({viewport:width,overflow:false,navigationVisible:true});
}
// Dialog query, focus and content survive a catalog refresh.
act(`(()=>{${visible}one('.broker-searchTrigger').click()})()`);
await until("!!one('dialog[open]')");
const dialogRefs=run('snapshot',['--interactive']).refs;
const global=Object.entries(dialogRefs).find(([,r])=>r.role==='searchbox'&&r.name==='Search assets');assert.ok(global);
run('fill',['--element',`@${global[0]}`,'--value','NVDA']);
await until("!!one('.broker-searchResult')");
act(`(()=>{${visible}one('dialog .broker-refresh').click()})()`);
assert.equal(read("one('#global-asset-search').value"),'NVDA');
await until("!one('dialog .broker-refresh').disabled");
assert.equal(read("one('#global-asset-search').value"),'NVDA');
run('keypress',['--key','Escape']);
assert.ok(read("document.activeElement===one('.broker-searchTrigger')"));
evidence.push({searchRefreshRetainsQuery:true,escapeRestoresFocus:true});
writeFileSync('docs/evidence/shared-data/live-checks.json',JSON.stringify(evidence,null,2)+'\n');
console.log(JSON.stringify(evidence));
