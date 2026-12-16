// Run against an authenticated Orca page with loaded Home and Portfolio data.
// Only aggregate request counts and loading state are recorded, never balances.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { setTimeout as pause } from "node:timers/promises";

const page = process.argv[2];
assert.ok(page, "Pass an authenticated Orca browser page ID on Home");
const cli = process.env.ORCA_CLI_COMMAND || "orca";
function run(command, args = []) {
  const response = JSON.parse(execFileSync(cli, [command, "--page", page, ...args, "--json"], { encoding: "utf8" }));
  assert.ok(response.ok, JSON.stringify(response.error));
  return response.result;
}
function evaluate(expression) {
  return JSON.parse(run("eval", ["--expression", `JSON.stringify(${expression})`]).result);
}
async function until(expression) {
  for (let i = 0; i < 100; i++) {
    if (evaluate(expression)) return;
    await pause(100);
  }
  assert.fail(`Timed out waiting for ${expression}`);
}
assert.equal(evaluate("location.pathname"), "/");
await until("!!document.querySelector('main h1') && ![...document.querySelectorAll('.ds-skeleton')].some(e => e.getClientRects().length)");
run("eval", ["--expression", `(() => {
  const original = window.fetch;
  const probe = window.__sessionNavigationProbe = { counts: {catalog: 0, market: 0, portfolio: 0, association: 0, session: 0}, shell: document.querySelector('.broker-shell'), flashes: 0 };
  window.fetch = (input, ...args) => {
    const url = new URL(typeof input === 'string' ? input : input.url, location.href);
    if (url.pathname === '/api/assets/catalog') probe.counts.catalog++;
    else if (url.pathname === '/api/assets/market-data') probe.counts.market++;
    else if (url.pathname === '/api/portfolio') url.searchParams.has('view') ? probe.counts.association++ : probe.counts.portfolio++;
    else if (url.pathname === '/api/auth/session') probe.counts.session++;
    return original(input, ...args);
  };
  probe.restore = () => { window.fetch = original; observer.disconnect(); };
  const observer = new MutationObserver(() => { if ([...document.querySelectorAll('.ds-skeleton')].some(e => e.getClientRects().length)) probe.flashes++; });
  observer.observe(document.body, { childList: true, subtree: true, attributes: true });
})()`]);
try {
  for (const [route, heading] of [["/portfolio", "Portfolio"], ["/", "Home"], ["/discover", "Discover"], ["/portfolio", "Portfolio"], ["/", "Home"]]) {
    run("eval", ["--expression", `document.querySelector('nav a[href="${route}"]').click()`]);
    await until(`location.pathname === ${JSON.stringify(route)} && [...document.querySelectorAll('main h1')].some(e => e.getClientRects().length && e.textContent === ${JSON.stringify(heading)})`);
    assert.equal(evaluate("window.__sessionNavigationProbe.shell === document.querySelector('.broker-shell')"), true);
  }
  const result = evaluate("({counts: window.__sessionNavigationProbe.counts, flashes: window.__sessionNavigationProbe.flashes})");
  assert.equal(result.flashes, 0, "navigation displayed a skeleton");
  for (const key of ["catalog", "market", "portfolio", "association"]) assert.equal(result.counts[key], 0, `${key} was fetched during warm navigation`);
  console.log(JSON.stringify(result));
} finally {
  run("eval", ["--expression", "window.__sessionNavigationProbe.restore()"]);
}
