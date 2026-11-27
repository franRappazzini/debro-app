// Run against check-auth-http.mjs --skip-build --serve-browser's synthetic server.
// Usage: node scripts/check-xstocks-browser.mjs <Orca browserPageId>
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { setTimeout as pause } from "node:timers/promises";
const page = process.argv[2]; assert.ok(page);
const directory = "docs/evidence/xstocks";
mkdirSync(directory, { recursive: true });
function run(command, args = []) {
  const response = JSON.parse(execFileSync(process.env.ORCA_CLI_COMMAND || "orca", [command, "--page", page, ...args, "--json"], { encoding: "utf8", maxBuffer: 2_000_000 }));
  assert.ok(response.ok, JSON.stringify(response)); return response.result;
}
const selectors = "const selectAll=s=>[...document.querySelectorAll(s)].filter(e=>e.getClientRects().length);const select=s=>selectAll(s)[0];";
function evaluate(expression) { return JSON.parse(run("eval", ["--expression", `JSON.stringify((()=>{${selectors}return (${expression})})())`]).result); }
function act(expression) { run("eval", ["--expression", `(()=>{${selectors}${expression}})()`]); }
async function until(expression) {
  for (let attempt = 0; attempt < 60; attempt++) { if (evaluate(expression)) return; await pause(100); }
  assert.fail(`Timed out: ${expression}`);
}
function goto(path) { run("goto", ["--url", `http://127.0.0.1:3199${path}`]); }
function capture(name) { copyFileSync(run("screenshot").path, `${directory}/${name}.png`); }
function fillSearch(name, value) {
  const snapshot = run("snapshot", ["--interactive"]);
  const entry = Object.entries(snapshot.refs).find(([, item]) => item.role === "searchbox" && item.name === name);
  assert.ok(entry, name); run("fill", ["--element", `@${entry[0]}`, "--value", value]);
}
const evidence = [];
goto("/discover");
run("viewport", ["--width", "1440", "--height", "1000"]);
await until("selectAll('tbody tr:not(.broker-featuredRow)').length===25");
await until("select('tbody').textContent.includes('$353.09')");
capture("discover-desktop");
act("[...selectAll('.broker-categories button')].find(b=>b.textContent==='ETFs').click()");
await until("selectAll('tbody tr:not(.broker-featuredRow)').length===1 && select('tbody').textContent.includes('SPYx')");
act("[...selectAll('.broker-categories button')].find(b=>b.textContent==='All assets').click()");
await until("selectAll('tbody tr:not(.broker-featuredRow)').length===25");
act("[...selectAll('.broker-pagination button')].find(b=>b.textContent==='Next').click()");
await until("selectAll('tbody tr:not(.broker-featuredRow)').length===5");
fillSearch("Search this table", "TEST27");
await until("selectAll('tbody tr:not(.broker-featuredRow)').length===1 && select('tbody').textContent.includes('TEST27p')");
assert.ok(evaluate("location.search.includes('q=TEST27')"));
evidence.push({ discover: "full catalog filtering, pagination, URL search and optional indicative USD prices passed" });
act("select('.broker-searchTrigger').click()");
await until("select('dialog')?.open");
fillSearch("Search assets", "apple");
await until("selectAll('.broker-searchResult').length===1");
run("viewport", ["--width", "320", "--height", "420", "--mobile"]);
await until("select('dialog').getBoundingClientRect().bottom<=420");
capture("search-mobile");
act("select('.broker-searchResult').click()");
await until("!!select('.broker-detailIdentity')");
assert.ok(evaluate("location.pathname.endsWith('/aaplx')"));
run("viewport", ["--width", "1440", "--height", "1000"]);
act("select('.broker-technical').open=true");
assert.ok(evaluate("select('.broker-technical').textContent.includes('XDmChzKHMWhtW6vSf4NEAFV7wiVptdMJu3BEBQZV5wc')"));
assert.ok(evaluate("select('.broker-technical').textContent.includes('TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb')"));
await until("select('.broker-detailQuote').textContent.includes('$353.09')");
assert.equal(evaluate("[...selectAll('.broker-tradeActions button')].every(b=>b.disabled)"), true);
assert.ok(evaluate("select('.broker-chartScope').textContent.includes('KRAKEN:AAPLXUSD')"));
capture("detail-desktop");
run("viewport", ["--width", "320", "--height", "844", "--mobile"]);
assert.equal(evaluate("document.documentElement.scrollWidth>innerWidth"), false);
capture("detail-mobile");
evidence.push({ detail: "API mint, Token-2022 data, reviewed TradingView mapping, disabled trading and 320px layout passed" });
// Advance only this isolated test tab's clock; the provider data is not altered.
act("window.__xstocksNow=Date.now;Date.now=()=>window.__xstocksNow()+61000");
await until("select('main').textContent.includes('Stale xStocks data')");
act("Date.now=()=>window.__xstocksNow()+301000");
await until("!select('.broker-detailIdentity') && select('main').textContent.includes('xStocks asset data is unavailable')");
act("Date.now=window.__xstocksNow;delete window.__xstocksNow");
evidence.push({ freshness: "open-tab stale state and five-minute expiry passed" });
goto("/assets/test27p");
await until("select('main').textContent.includes('Unavailable — mint not verified')");
goto("/assets/not-an-asset");
await until("select('h1')?.textContent==='Asset unavailable'");
goto("/");
await until("!!select('.broker-home')");
assert.ok(evaluate("select('main').textContent.includes('$')"));
goto("/portfolio");
await until("!!select('tbody')");
assert.ok(evaluate("select('tbody').textContent.includes('$')"));
evidence.push({ unavailableAndHoldings: "unverified/missing asset states and illustrative Home/Portfolio passed" });
writeFileSync(`${directory}/browser-checks.json`, JSON.stringify(evidence, null, 2) + "\n");
console.log("Passed xStocks browser checks: Discover, search, detail, charts, responsive layout, stale expiry, unavailable assets and demo holdings.");
