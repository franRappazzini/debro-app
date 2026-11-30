// Signed-in actual Vercel development acceptance; no mocked APIs or session access.
// Usage: node scripts/check-xstocks-live-browser.mjs <Orca browserPageId>
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { setTimeout as pause } from "node:timers/promises";
const page = process.argv[2]; assert.ok(page);
const origin = "https://dev.debro.finance";
const directory = "/tmp/debro-stage-acceptance"; mkdirSync(directory, { recursive: true });
function run(command, args = []) {
  const response = JSON.parse(execFileSync(process.env.ORCA_CLI_COMMAND || "orca", [command, "--page", page, ...args, "--json"], { encoding: "utf8", maxBuffer: 2_000_000 }));
  assert.ok(response.ok, JSON.stringify(response)); return response.result;
}
const selectors = "const all=s=>[...document.querySelectorAll(s)].filter(e=>e.getClientRects().length);const one=s=>all(s)[0];";
function evaluate(expression) { return JSON.parse(run("eval", ["--expression", `JSON.stringify((()=>{${selectors}return (${expression})})())`]).result); }
function act(expression) { run("eval", ["--expression", `(()=>{${selectors}${expression}})()`]); }
async function until(expression) {
  for (let attempt = 0; attempt < 120; attempt++) { if (evaluate(expression)) return; await pause(250); }
  assert.fail(`Timed out: ${expression}`);
}
function capture(name) { copyFileSync(run("screenshot").path, `${directory}/${name}.png`); }
function fill(name, value) {
  const refs = run("snapshot", ["--interactive"]).refs;
  const entry = Object.entries(refs).find(([, item]) => item.role === "searchbox" && item.name === name);
  assert.ok(entry); run("fill", ["--element", `@${entry[0]}`, "--value", value]);
}
run("goto", ["--url", `${origin}/design-preview/discover`]);
run("viewport", ["--width", "1440", "--height", "1000"]);
await until("all('tbody tr').length===25 && one('tbody').textContent.includes('$')");
const first = evaluate("all('tbody a').map(a=>a.getAttribute('href'))");
assert.equal(new Set(first).size, 25);
const total = evaluate("one('.broker-tableFooter p').textContent");
assert.ok(evaluate("one('main .broker-catalogStatus').textContent.includes('Stage API · Devnet')"));
const quoteReply = run("eval", ["--expression", `(async()=>{const r=await fetch('/api/assets/prices?asset=aaplx&asset=nvdax&asset=brk.bx');return JSON.stringify({status:r.status,data:await r.json()})})()`]);
const api = JSON.parse(quoteReply.result);
assert.equal(api.status, 200); assert.equal(api.data.currency, "USD"); assert.equal(api.data.indicative, true);
const apple = api.data.quotes.find(quote => quote.id === "aaplx");
assert.equal(typeof apple.priceUsd, "number");
const dollars = price => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(price);
assert.ok(evaluate(`all('tbody tr').find(row=>row.textContent.includes('AAPLx')).textContent.includes(${JSON.stringify(dollars(apple.priceUsd))})`));
capture("discover-live");
act("all('.broker-pagination button').find(b=>b.textContent==='Next').click()");
await until("location.search.includes('page=2') && all('tbody tr').length===25");
const second = evaluate("all('tbody a').map(a=>a.getAttribute('href'))");
assert.equal(new Set([...first, ...second]).size, 50);
fill("Search this table", "BRK.Bx");
await until("all('tbody tr').length===1 && one('tbody').textContent.includes('BRK.Bx')");
act("one('tbody a').click()");
await until("!!one('.broker-detailIdentity') && location.pathname.endsWith('/brk.bx')");
assert.ok(evaluate("one('h1').textContent.length>0"));
act("one('.broker-searchTrigger').click()");
await until("!!one('dialog[open]')");
fill("Search assets", "NVDA");
await until("!!one('.broker-searchResult[href=\"/design-preview/assets/nvdax\"]')");
act("one('.broker-searchResult[href=\"/design-preview/assets/nvdax\"]').click()");
await until("location.pathname.endsWith('/nvdax') && !!one('.broker-detailIdentity') && one('.broker-detailQuote strong').textContent.includes('$')");
assert.ok(evaluate("one('.broker-chartPanel').textContent.includes('NVDA')"));
assert.ok(evaluate("one('main').textContent.includes('Verified on Devnet')"));
assert.ok(evaluate("all('.broker-tradeActions button').length===2 && all('.broker-tradeActions button').every(button=>button.disabled)"));
act("one('.broker-technical').open=true");
const nvidia = api.data.quotes.find(quote => quote.id === "nvdax");
assert.ok(evaluate(`one('.broker-technical').textContent.includes(${JSON.stringify(nvidia.mint)})`));
capture("detail-live");
run("viewport", ["--width", "320", "--height", "844", "--mobile"]);
await until("document.documentElement.scrollWidth<=innerWidth"); capture("detail-mobile-live");
act("document.querySelector('.shell-nav a[href=\"/design-preview\"]').click()");
await until("!!one('.home')");
assert.ok(evaluate("one('.home-invested').textContent.includes('$')"));
act("document.querySelector('.shell-nav a[href=\"/design-preview/portfolio\"]').click()");
await until("all('tbody tr').length===3");
assert.ok(evaluate("one('tbody').textContent.includes('$')"));
act("document.querySelector('.shell-nav a[href=\"/design-preview/discover\"]').click()");
await until("!!one('.broker-tableToolbar')");
const result = { origin, checkedAt: new Date().toISOString(), total, firstTwoPagesUnique: 50,
  catalog: "Stage on Devnet", priceEndpoint: api, dottedDetail: "BRK.Bx rendered", searchToDetail: "NVDAx rendered with USD price, chart and verified mint",
  mobile: "320px no horizontal overflow", holdings: "Home invested value and Portfolio rows use the real read model", screenshots: directory };
writeFileSync(`${directory}/results.json`, JSON.stringify(result, null, 2) + "\n");
console.log(JSON.stringify(result, null, 2));
