// Usage: node scripts/check-research-responsive-browser.mjs <Orca browserPageId>
// Expects an authenticated session already set on the page and the fixture
// server described in docs/evidence/issue-230/README.md.
import { execFileSync } from "node:child_process";
import { setTimeout } from "node:timers/promises";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";

const page = process.argv[2];
assert.ok(page, "Pass an Orca browser page ID");
const origin = process.env.DEBRO_BROWSER_ORIGIN || "http://localhost:3001";
const directory = process.env.DEBRO_BROWSER_EVIDENCE_DIR || "docs/evidence/issue-230";
mkdirSync(directory, { recursive: true });
function run(command, args = []) {
  const reply = JSON.parse(execFileSync(process.env.ORCA_CLI_COMMAND || "orca", [command, "--page", page, ...args, "--json"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }));
  assert.ok(reply.ok, JSON.stringify(reply));
  return reply.result;
}
function evaluate(expression) { return JSON.parse(run("eval", ["--expression", `JSON.stringify(${expression})`]).result); }
function clickText(selector, text) { run("eval", ["--expression", `[...document.querySelectorAll(${JSON.stringify(selector)})].find(el => el.textContent.trim() === ${JSON.stringify(text)})?.click()`]); }
async function until(expression, label = expression) {
  for (let attempt = 0; attempt < 80; attempt++) {
    if (evaluate(expression)) return;
    await setTimeout(150);
  }
  assert.fail(`Timed out: ${label}`);
}
async function viewport(width, mobile = true) {
  run("viewport", ["--width", String(width), "--height", "844", ...(mobile ? ["--mobile"] : [])]);
  await until(`innerWidth===${width}`, `viewport ${width}`);
}
function capture(name, selector = ".detail-financials [role=tabpanel] > .detail-financials__tableWrap") {
  evaluate(`document.querySelector(${JSON.stringify(selector)})?.scrollIntoView({ block: "center" })`);
  copyFileSync(run("screenshot").path, `${directory}/${name}.png`);
}
function openResearch() { clickText(".ds-tabs button", "Company research"); }
const pageWidth = () => evaluate(`({ viewport: innerWidth, document: document.documentElement.scrollWidth })`);
function assertNoPageOverflow(label) {
  const width = pageWidth();
  assert.ok(width.document <= width.viewport, `${label}: document ${width.document} exceeds viewport ${width.viewport}`);
  return width;
}
const statementWrap = `document.querySelector(".detail-financials [role=tabpanel] > .detail-financials__tableWrap")`;
const statementTable = `document.querySelector(".detail-financials [role=tabpanel] > .detail-financials__tableWrap > .detail-financials-table")`;
const results = [];
function record(entry) { results.push(entry); console.log(JSON.stringify(entry)); }

run("goto", ["--url", `${origin}/assets/jpmx`]);
await until(`!!document.querySelector(".ds-tabs button")`, "asset page");
openResearch();
await until(`!!${statementTable}`, "research statement table");
clickText("[role=radiogroup][aria-label='Period'] [role=radio]", "Quarterly");
await until(`!!${statementTable} && document.querySelectorAll(".detail-financials [role=tabpanel] > .detail-financials__tableWrap > .detail-financials-table thead th").length>2`, "quarterly periods");

for (const width of [320, 375, 390, 430]) {
  await viewport(width);
  assertNoPageOverflow(`${width}px`);
  const layout = evaluate(`(() => {
    const wrap = ${statementWrap};
    const table = ${statementTable};
    const metric = table.querySelector("tbody th").getBoundingClientRect().width;
    const period = table.querySelector("thead th:nth-child(2)").getBoundingClientRect().width;
    wrap.scrollLeft = 200;
    const stickyLeft = table.querySelector("tbody th").getBoundingClientRect().left;
    const wrapLeft = wrap.getBoundingClientRect().left;
    const scrolled = wrap.scrollLeft;
    wrap.scrollLeft = 0;
    return { metric: Math.round(metric), period: Math.round(period), client: wrap.clientWidth, scroll: wrap.scrollWidth, scrolled, sticky: Math.abs(stickyLeft - wrapLeft) < 1 };
  })()`);
  assert.ok(layout.scroll > layout.client, `${width}px: table must scroll locally`);
  assert.ok(layout.scrolled > 0, `${width}px: local scroll must move`);
  assert.ok(layout.sticky, `${width}px: metric column must stay pinned`);
  assert.ok(layout.metric + layout.period <= layout.client, `${width}px: one full period must fit beside the metric column (${layout.metric}+${layout.period} > ${layout.client})`);
  record({ width, page: "pass", localScroll: "pass", stickyMetric: "pass", fullPeriodVisible: "pass", ...layout });
  if (width === 320) capture("research-320");
}

// The chart exact-values disclosure used to widen the mobile layout viewport.
await viewport(320);
evaluate(`(() => { const d=[...document.querySelectorAll("details")].find(d => /View values/i.test(d.querySelector("summary")?.textContent ?? "")); if (d) d.open = true; return !!d; })()`);
await setTimeout(300);
assertNoPageOverflow("chart values open");
const chartLayout = evaluate(`(() => { const d=[...document.querySelectorAll("details")].find(d => d.open && d.querySelector(".detail-financials__tableWrap")); const w=d.querySelector(".detail-financials__tableWrap"); return { client: w.clientWidth, scroll: w.scrollWidth }; })()`);
assert.ok(chartLayout.scroll > chartLayout.client, "chart values must scroll locally");
capture("research-320-chart-values", "details[open]");
evaluate(`(() => { const d=[...document.querySelectorAll("details")].find(d => /View values/i.test(d.querySelector("summary")?.textContent ?? "")); if (d) d.open = false; return true; })()`);
record({ chartValues: "pass", ...chartLayout });

// Changing statement or mode resets the local scroll instead of hiding new data.
await viewport(320);
for (const [selector, label, group] of [
  ["[role=radiogroup][aria-label='Financial statement'] [role=radio]", "Balance sheet", "statement"],
  ["[role=radiogroup][aria-label='Financial statement'] [role=radio]", "Cash flow", "statement"],
  ["[role=radiogroup][aria-label='Financial statement'] [role=radio]", "Profitability and growth", "statement"],
  ["[role=radiogroup][aria-label='Financial statement'] [role=radio]", "Income statement", "statement"],
  ["[role=radiogroup][aria-label='Period'] [role=radio]", "TTM", "mode"],
  ["[role=radiogroup][aria-label='Period'] [role=radio]", "Annual", "mode"],
  ["[role=radiogroup][aria-label='Period'] [role=radio]", "Quarterly", "mode"],
]) {
  evaluate(`${statementWrap}.scrollLeft = 200`);
  clickText(selector, label);
  await setTimeout(350);
  assertNoPageOverflow(`${group}:${label}`);
  assert.equal(evaluate(`${statementWrap}.scrollLeft`), 0, `${group}:${label} must reset the local scroll`);
  record({ switch: label, group, scrollReset: "pass", page: "pass" });
}

// Evidence dialog stays inside the narrow viewport.
await viewport(320);
run("eval", ["--expression", `document.querySelector(${JSON.stringify(".detail-financials [role=tabpanel] > .detail-financials__tableWrap .detail-financials-value")}).click()`]);
await until(`!!document.querySelector(".detail-financials__evidencePanel:popover-open")`, "evidence panel");
const panel = evaluate(`(() => { const p=document.querySelector(".detail-financials__evidencePanel:popover-open").getBoundingClientRect(); return { left: Math.round(p.left), right: Math.round(p.right), width: Math.round(p.width), viewport: innerWidth }; })()`);
assert.ok(panel.left >= 0 && panel.right <= panel.viewport, `evidence panel ${JSON.stringify(panel)} outside viewport`);
capture("research-320-evidence");
run("eval", ["--expression", `document.querySelector(".detail-financials__evidencePanel:popover-open .detail-financials__evidenceClose").click()`]);
record({ evidence: "pass", ...panel });

// Filings keep their own local scroll.
clickText(".ds-tabs button", "Filings");
await until(`!!document.querySelector(".detail-financials table")`, "filings table");
assertNoPageOverflow("filings");
const filings = evaluate(`(() => { const w=document.querySelector(".detail-financials__tableWrap"); w.scrollLeft=150; return { client: w.clientWidth, scroll: w.scrollWidth, left: w.scrollLeft }; })()`);
assert.ok(filings.scroll > filings.client && filings.left > 0, "filings must scroll locally");
capture("research-320-filings");
record({ filings: "pass", ...filings });
clickText(".ds-tabs button", "Financials");
await until(`!!${statementTable}`, "research table back");

// Another asset mounts cleanly.
run("goto", ["--url", `${origin}/assets/aaplx`]);
await until(`!!document.querySelector(".ds-tabs button")`, "asset page");
openResearch();
await until(`!!${statementTable}`, "aaplx research table");
assertNoPageOverflow("asset navigation");
record({ assetNavigation: "pass" });

// Desktop presentation is preserved (no compact cap).
await viewport(1440, false);
const desktop = evaluate(`(() => { const t=${statementTable}; return { metric: Math.round(t.querySelector("tbody th").getBoundingClientRect().width), table: Math.round(t.getBoundingClientRect().width) }; })()`);
assertNoPageOverflow("desktop");
assert.ok(desktop.metric > 144, `desktop metric column should not use the mobile cap: ${desktop.metric}`);
capture("research-1440");
record({ desktop: "pass", ...desktop });

writeFileSync(`${directory}/browser-checks.json`, JSON.stringify(results, null, 2) + "\n");
console.log(`Pass: Research stays inside the page at 320/375/390/430/1440, scrolls locally, keeps one full period beside the pinned metric column, resets stale scroll, and keeps the evidence panel and filings inside the viewport.`);
