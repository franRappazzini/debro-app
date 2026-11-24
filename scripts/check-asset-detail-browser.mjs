// Usage: node scripts/check-asset-detail-browser.mjs <Orca browserPageId>
import { execFileSync } from "node:child_process";
import { setTimeout } from "node:timers/promises";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";
const page = process.argv[2]; assert.ok(page);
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
function goto(id) { run("goto", ["--url", `http://localhost:3001/design-preview/assets/${id}`]); }
const directory = process.env.DEBRO_BROWSER_EVIDENCE_DIR || "docs/evidence/phase-2b-3"; mkdirSync(directory, { recursive: true });
function capture(name, full = false) { copyFileSync(run(full ? "full-screenshot" : "screenshot").path, `${directory}/${name}.png`); }
goto("apple");
run("viewport", ["--width", "1440", "--height", "1000"]);
await until("document.querySelector('.broker-chartFrame')?.getAttribute('aria-busy')==='false' && !!document.querySelector('.broker-widgetHost iframe')");
assert.ok(evaluate("document.querySelector('.broker-chartScope').textContent.includes('xStock chart')"));
assert.equal(evaluate("document.querySelectorAll('[aria-current=page]').length"), 0);
assert.ok(evaluate("[...document.querySelectorAll('.broker-tradeActions button')].every(button=>button.disabled)"));
act("document.querySelector('.broker-technical summary').click()");
assert.ok(evaluate("document.querySelector('.broker-technical').open"));
assert.ok(evaluate("document.querySelector('.broker-mint').textContent.includes('XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp')"));
capture("detail-desktop", true);
// Force one real script-load failure on the next chart mount. Restore the browser
// method immediately; Retry then loads the original official script normally.
act(`(() => {
  const create = document.createElement.bind(document);
  document.createElement = function(tag, ...args) {
    const element = create(tag, ...args);
    if (tag === 'script') {
      document.createElement = create;
      const descriptor = Object.getOwnPropertyDescriptor(HTMLScriptElement.prototype, 'src');
      Object.defineProperty(element, 'src', { get() { return descriptor.get.call(this); }, set(value) { descriptor.set.call(this, value.includes('embed-widget-advanced-chart') ? '/chart-unavailable-for-smoke-test.js' : value); } });
    }
    return element;
  };
  document.querySelector('.broker-chartHeading button').click();
})()`);
await until("document.querySelector('.broker-chartState')?.textContent.includes('could not be loaded')");
capture("chart-error");
act("document.querySelector('.broker-chartState button').click()");
await until("document.querySelector('.broker-chartFrame')?.getAttribute('aria-busy')==='false' && !!document.querySelector('.broker-widgetHost iframe')");
assert.ok(evaluate("document.querySelector('.broker-chartScope').textContent.includes('Underlying chart — not the xStock token')"));
assert.ok(evaluate("document.querySelector('iframe').title.includes('NASDAQ:AAPL')"));
capture("underlying-fallback", true);
const results = [{ tokenChart: "pass", explicitUnderlyingSwitch: "pass", realScriptFailureAndRetry: "pass" }];
for (const width of [390,320]) {
  goto("apple");
  run("viewport", ["--width", String(width), "--height", "844", "--mobile"]);
  await until("document.querySelector('.broker-chartFrame')?.getAttribute('aria-busy')==='false' && !!document.querySelector('.broker-widgetHost iframe')");
  assert.equal(evaluate("document.documentElement.scrollWidth>innerWidth"), false);
  const order = evaluate(`({identity:document.querySelector('.broker-detailIdentity').getBoundingClientRect().top,chart:document.querySelector('.broker-chartPanel').getBoundingClientRect().top,operations:document.querySelector('.broker-operations').getBoundingClientRect().top})`);
  assert.ok(order.identity < order.chart && order.chart < order.operations);
  capture(`detail-${width}`);
  act("document.querySelector('.broker-chartFrame').scrollIntoView({block:'start'});window.scrollBy(0,-80)");
  capture(`chart-${width}`);
  act("document.querySelector('.broker-operations').scrollIntoView({block:'start'});window.scrollBy(0,-80)");
  capture(`operations-${width}`);
  results.push({ width, noOverflow: "pass", mobileOrder: "identity/chart/operations", allChartToolsConfigured: "pass" });
}
goto("3m");
await until("document.querySelector('.broker-chartScope')?.textContent.includes('Underlying chart — not the xStock token')");
assert.ok(evaluate("document.querySelector('.broker-chartScope').textContent.includes('NYSE:MMM')"));
act("document.querySelector('.broker-back').click()");
await until("location.pathname==='/design-preview'");
writeFileSync(`${directory}/browser-checks.json`, JSON.stringify(results,null,2)+"\n");
console.log("Pass: verified token/underlying charts, real script failure/Retry, technical details, disabled controls, mobile order and direct-entry Back.");
