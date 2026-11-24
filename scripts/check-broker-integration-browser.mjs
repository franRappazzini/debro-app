// Usage: node scripts/check-broker-integration-browser.mjs <Orca browserPageId>
import { execFileSync } from "node:child_process";
import { setTimeout } from "node:timers/promises";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";
const page = process.argv[2]; assert.ok(page);
const directory = "docs/evidence/phase-2b-4"; mkdirSync(directory, { recursive: true });
function run(command, args = []) {
  const reply = JSON.parse(execFileSync(process.env.ORCA_CLI_COMMAND || "orca", [command, "--page", page, ...args, "--json"], { encoding: "utf8" }));
  assert.ok(reply.ok, JSON.stringify(reply)); return reply.result;
}
function evaluate(expression) { return JSON.parse(run("eval", ["--expression", `JSON.stringify(${expression})`]).result); }
function act(expression) { run("eval", ["--expression", expression]); }
async function until(expression) {
  for (let attempt = 0; attempt < 80; attempt++) { if (evaluate(expression)) return; await setTimeout(100); }
  assert.fail(`Timed out: ${expression}`);
}
function goto(path) { run("goto", ["--url", `http://localhost:3001${path}`]); }
function capture(name) { copyFileSync(run("screenshot").path, `${directory}/${name}.png`); }
const evidence = [];
for (const [script,subdirectory,path] of [["check-broker-browser.mjs","home","/design-preview"],["check-financial-tables-browser.mjs","tables","/design-preview/discover"],["check-asset-detail-browser.mjs","detail","/design-preview/assets/apple"]]) {
  goto(path);
  execFileSync(process.execPath, [`scripts/${script}`,page], { stdio: "inherit", env: { ...process.env, DEBRO_BROWSER_EVIDENCE_DIR: `${directory}/${subdirectory}` } });
  evidence.push({ script, result: "pass" });
}
// The preview-only viewport policy leaves browser zoom available.
goto("/design-preview");
assert.ok(evaluate("document.querySelector('meta[name=viewport]').content.includes('interactive-widget=resizes-content')"));
assert.ok(evaluate("!document.querySelector('meta[name=viewport]').content.includes('user-scalable=no')"));
run("viewport", ["--width", "320", "--height", "420", "--mobile"]);
act("document.querySelector('.broker-searchTrigger').click()");
await until("document.querySelector('dialog').open");
const snapshot = run("snapshot", ["--interactive"]);
const search = Object.entries(snapshot.refs).find(([,value]) => value.role === "searchbox" && value.name === "Search assets");
assert.ok(search);
run("fill", ["--element", `@${search[0]}`, "--value", "xStock"]);
await until("document.querySelectorAll('.broker-searchResult').length===30");
const modal = evaluate(`({rect:document.querySelector('dialog').getBoundingClientRect().toJSON(),results:document.querySelector('.broker-searchResults').getBoundingClientRect().toJSON(),scrollable:document.querySelector('.broker-searchResults').scrollHeight>document.querySelector('.broker-searchResults').clientHeight,focus:document.activeElement.id})`);
assert.ok(modal.rect.top >= 0 && modal.rect.bottom <= 420);
assert.ok(modal.scrollable);
assert.ok(modal.results.bottom <= modal.rect.bottom);
assert.equal(modal.focus, "global-asset-search");
capture("search-reduced-height");
run("keypress", ["--key", "Escape"]);
assert.equal(evaluate("document.body.style.overflow"), "");
evidence.push({ reducedHeight: "320×420", modalFitAndResultsScrolling: "pass" });
// Landscape phones retain the mobile navigation and respect the short viewport.
run("viewport", ["--width", "844", "--height", "390", "--mobile"]);
assert.equal(evaluate("Math.round(document.querySelector('.broker-nav').getBoundingClientRect().bottom)"),390);
act("document.querySelector('.broker-searchTrigger').click()");
await until("document.querySelector('dialog').open");
assert.ok(evaluate("document.querySelector('dialog').getBoundingClientRect().bottom<=390"));
capture("search-landscape");
run("keypress", ["--key", "Escape"]);
evidence.push({ landscapePhone: "844×390", navigationAndModalFit: "pass" });
// Check skip-link alignment after scrolling past sticky navigation.
goto("/design-preview/discover");
run("viewport", ["--width", "390", "--height", "844", "--mobile"]);
await until("document.querySelectorAll('tbody tr').length===25");
act("window.scrollTo(0,600);document.querySelector('.skip-link').click()");
await until("document.activeElement.id==='main-content'");
const geometry = evaluate(`({main:document.querySelector('main').getBoundingClientRect().top,header:document.querySelector('.broker-header').getBoundingClientRect().bottom})`);
assert.ok(geometry.main >= geometry.header);
evidence.push({ skipLinkClearOfStickyHeader: "pass" });
// Unknown assets report unavailability without inventing successful content.
goto("/design-preview/assets/not-in-demo");
await until("document.querySelector('h1')?.textContent==='Asset unavailable'");
assert.equal(evaluate("document.querySelectorAll('.broker-tradeActions').length"),0);
capture("asset-unavailable");
// Longest instrument identity and expanded mint fit narrow mobile layouts.
goto("/design-preview/assets/air-products-and-chemicals");
run("viewport", ["--width", "320", "--height", "844", "--mobile"]);
await until("!!document.querySelector('.broker-technical summary')");
act("document.querySelector('.broker-technical summary').click()");
assert.equal(evaluate("document.documentElement.scrollWidth>innerWidth"),false);
evidence.push({ unavailableAssetAndLongMetadata: "pass" });
// The unrelated root keeps its original content and default viewport policy.
goto("/");
assert.equal(evaluate("document.querySelector('h1').textContent"),"Clarity comes first.");
assert.equal(evaluate("!!document.querySelector('.broker-shell')"),false);
assert.equal(evaluate("document.querySelector('meta[name=viewport]').content.includes('interactive-widget')"),false);
evidence.push({ originalPublicRoot: "pass" });
goto("/design-preview");
run("viewport", ["--width", "1440", "--height", "900"]);
writeFileSync(`${directory}/integration-checks.json`, JSON.stringify(evidence,null,2)+"\n");
console.log("Pass: full brokerage regression, reduced-height modal, skip link, unavailable asset, long metadata and preserved public root.");
