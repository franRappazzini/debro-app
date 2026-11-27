// Usage: node scripts/check-financial-tables-browser.mjs <Orca browserPageId>
import { execFileSync } from "node:child_process";
import { setTimeout } from "node:timers/promises";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";
const page = process.argv[2];
assert.ok(page, "Pass a production-preview Orca browser page ID");
function run(command, args = []) {
  const reply = JSON.parse(execFileSync(process.env.ORCA_CLI_COMMAND || "orca", [command, "--page", page, ...args, "--json"], { encoding: "utf8" }));
  assert.ok(reply.ok, JSON.stringify(reply)); return reply.result;
}
function evaluate(expression) { return JSON.parse(run("eval", ["--expression", `JSON.stringify(${expression})`]).result); }
function click(selector) { run("eval", ["--expression", `document.querySelector(${JSON.stringify(selector)}).click()`]); }
async function until(expression) {
  for (let attempt = 0; attempt < 40; attempt++) { if (evaluate(expression)) return; await setTimeout(100); }
  assert.fail(`Timed out: ${expression}`);
}
function goto(path) { run("goto", ["--url", `http://localhost:3001${path}`]); }
const directory = process.env.DEBRO_BROWSER_EVIDENCE_DIR || "docs/evidence/phase-2b-2"; mkdirSync(directory, { recursive: true });
function capture(name) { copyFileSync(run("screenshot").path, `${directory}/${name}.png`); }
goto("/discover");
run("viewport", ["--width", "1440", "--height", "900"]);
await until("document.querySelectorAll('tbody tr:not(.broker-featuredRow)').length===25");
assert.equal(evaluate("document.querySelector('thead th').getAttribute('aria-sort')"), "ascending");
assert.equal(evaluate("document.querySelector('tbody tr:first-child a').getAttribute('href')"), "/assets/debro-demo");
capture("discover-desktop");
click(".broker-pagination button:last-child");
await until("document.querySelectorAll('tbody tr:not(.broker-featuredRow)').length===5");
assert.ok(evaluate("location.search.includes('page=2')"));
click(".broker-categories button:last-child");
await until("document.querySelectorAll('tbody tr:not(.broker-featuredRow)').length===2");
assert.ok(evaluate("!location.search.includes('page=')"));
click(".broker-categories button:first-child");
await until("document.querySelectorAll('tbody tr:not(.broker-featuredRow)').length===25");
const snapshot = run("snapshot", ["--interactive"]);
const search = Object.entries(snapshot.refs).find(([,value]) => value.role === "searchbox" && value.name === "Search this table");
assert.ok(search);
run("fill", ["--element", `@${search[0]}`, "--value", "TSLA"]);
await until("document.querySelectorAll('tbody tr:not(.broker-featuredRow)').length===1");
assert.ok(evaluate("document.querySelector('tbody').textContent.includes('TSLAx')"));
run("fill", ["--element", `@${search[0]}`, "--value", "no fixture matches"]);
await until("document.querySelectorAll('tbody tr:not(.broker-featuredRow)').length===0");
assert.ok(evaluate("document.querySelector('.broker-empty').textContent.includes('No assets match')"));
click(".broker-empty button");
await until("document.querySelectorAll('tbody tr:not(.broker-featuredRow)').length===25");
click("thead th:nth-child(4) button");
click("thead th:nth-child(4) button");
await until("document.querySelector('thead th:nth-child(4)').getAttribute('aria-sort')==='descending'");
click(".broker-pagination button:last-child");
await until("document.querySelectorAll('tbody tr:not(.broker-featuredRow)').length===5");
const saved = evaluate("location.href");
click("tbody tr:not(.broker-featuredRow) td:last-child");
await until("location.pathname.includes('/assets/')");
assert.equal(evaluate("document.querySelectorAll('[aria-current=page]').length"), 0);
click(".broker-backLink");
await until(`location.href===${JSON.stringify(saved)}`);
assert.equal(evaluate("document.querySelectorAll('main:not([hidden]) tbody tr:not(.broker-featuredRow)').length"), 5);
const results = [{ filteringSortingPaginationAndRestoration: "pass" }];
for (const [mode,path] of [["discover","/discover"],["portfolio","/portfolio"]]) {
  goto(path); await until("!!document.querySelector('tbody tr')");
  for (const width of [390,320]) {
    run("viewport", ["--width", String(width), "--height", "844", "--mobile"]);
    const before = evaluate("document.querySelector('tbody th').getBoundingClientRect().left");
    run("eval", ["--expression", "document.querySelector('.broker-tableScroll').scrollLeft=500"]);
    const after = evaluate("document.querySelector('tbody th').getBoundingClientRect().left");
    assert.equal(before, after);
    assert.equal(evaluate("document.documentElement.scrollWidth>innerWidth"), false);
    assert.equal(evaluate("document.querySelectorAll('thead th').length"), 5);
    assert.ok(evaluate("document.querySelector('.broker-tableScroll').scrollLeft>0"));
    capture(`${mode}-${width}-scrolled`);
    run("eval", ["--expression", "document.querySelector('.broker-tableScroll').scrollLeft=0"]);
    capture(`${mode}-${width}`);
    results.push({ mode, width, stickyAsset: "pass", allFiveColumns: "pass", noPageOverflow: "pass" });
  }
  if (mode === "portfolio") {
    assert.equal(evaluate("document.querySelector('thead th:last-child').getAttribute('aria-sort')"), "descending");
    assert.equal(evaluate("document.querySelectorAll('.broker-pagination').length"), 0);
    run("viewport", ["--width", "1440", "--height", "900"]); capture("portfolio-desktop");
  }
}
writeFileSync(`${directory}/browser-checks.json`, JSON.stringify(results,null,2)+"\n");
console.log("Pass: filters, search, sorting, pagination, Back restoration and both responsive sticky tables.");
