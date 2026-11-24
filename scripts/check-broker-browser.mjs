// Optional production-browser smoke check. Not part of headless CI unit tests.
// Usage: node scripts/check-broker-browser.mjs <Orca browserPageId>
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
const page = process.argv[2];
assert.ok(page, "Pass an Orca browser page ID already open at the production preview");
const cli = process.env.ORCA_CLI_COMMAND || "orca";
function run(command, args = []) {
  const reply = JSON.parse(execFileSync(cli, [command, "--page", page, ...args, "--json"], { encoding: "utf8" }));
  assert.ok(reply.ok, JSON.stringify(reply));
  return reply.result;
}
function evaluate(expression) { return JSON.parse(run("eval", ["--expression", `JSON.stringify(${expression})`]).result); }
function activate(selector) { run("eval", ["--expression", `document.querySelector(${JSON.stringify(selector)}).click()`]); }
const directory = process.env.DEBRO_BROWSER_EVIDENCE_DIR || "docs/evidence/phase-2b-1";
mkdirSync(directory, { recursive: true });
const results = [];
for (const [name, width, height] of [["desktop", 1440, 900], ["mobile", 390, 844], ["small-mobile", 320, 740]]) {
  run("viewport", ["--width", String(width), "--height", String(height), ...(width < 641 ? ["--mobile"] : [])]);
  const state = evaluate(`({overflow:document.documentElement.scrollWidth>innerWidth,active:document.querySelector('[aria-current="page"]')?.textContent,disabled:[...document.querySelectorAll('.broker-header button:disabled')].length,navBottom:document.querySelector('nav').getBoundingClientRect().bottom,logos:!!document.querySelector('.broker-logo')})`);
  assert.equal(state.overflow, false);
  assert.equal(state.active, "Home");
  assert.equal(state.disabled, 3);
  assert.ok(state.logos);
  if (width < 641) assert.equal(Math.round(state.navBottom), height);
  run("eval", ["--expression", "document.activeElement.blur()"]);
  copyFileSync(run("screenshot").path, `${directory}/${name}.png`);
  activate(".broker-searchTrigger");
  const modal = evaluate(`({open:document.querySelector('dialog').open,value:document.querySelector('input').value,results:document.querySelectorAll('.broker-searchResult').length,focus:document.activeElement.id,rect:document.querySelector('dialog').getBoundingClientRect().toJSON()})`);
  assert.equal(modal.open, true);
  assert.equal(modal.value, "");
  assert.equal(modal.results, 0);
  assert.equal(modal.focus, "global-asset-search");
  assert.ok(modal.rect.left > 0 && modal.rect.right < width);
  if (width === 1440) assert.equal(modal.rect.width, 460);
  copyFileSync(run("screenshot").path, `${directory}/${name}-search.png`);
  run("keypress", ["--key", "Tab"]);
  assert.ok(evaluate("document.querySelector('dialog').contains(document.activeElement)"));
  run("keypress", ["--key", "Escape"]);
  assert.deepEqual(evaluate(`({closed:!document.querySelector('dialog').open,focus:document.activeElement.getAttribute('aria-label'),scroll:document.body.style.overflow})`), { closed: true, focus: "Search assets", scroll: "" });
  results.push({ name, width, height, ...state, modalWidth: modal.rect.width, keyboardFocusAndEscape: "pass" });
}
writeFileSync(`${directory}/browser-checks.json`, JSON.stringify(results, null, 2) + "\n");
console.log("Pass: responsive Home, disabled controls, empty-first modal, focus containment, Escape and scroll restoration at three viewport sizes.");
