// Optional production-browser smoke check. Not part of headless CI unit tests.
// Usage: node scripts/check-broker-browser.mjs <Orca browserPageId>
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
const page = process.argv[2];
assert.ok(page, "Pass an Orca browser page ID already open on authenticated Home");
const cli = process.env.ORCA_CLI_COMMAND || "orca";
function run(command, args = []) {
  const reply = JSON.parse(execFileSync(cli, [command, "--page", page, ...args, "--json"], { encoding: "utf8" }));
  assert.ok(reply.ok, JSON.stringify(reply));
  return reply.result;
}
function evaluate(expression) {
  return JSON.parse(run("eval", ["--expression", `JSON.stringify((() => {
    const visible = selector => [...document.querySelectorAll(selector)].find(node => node.getClientRects().length);
    const header = visible('.shell-header');
    return (${expression});
  })())`]).result);
}
function activate(selector) { evaluate(`(header.querySelector(${JSON.stringify(selector)}).click(), true)`); }
const directory = process.env.DEBRO_BROWSER_EVIDENCE_DIR || "docs/evidence/phase-2b-1";
mkdirSync(directory, { recursive: true });
const results = [];
for (const [name, width, height] of [["desktop", 1440, 900], ["mobile", 390, 844], ["small-mobile", 320, 740]]) {
  run("viewport", ["--width", String(width), "--height", String(height), ...(width < 641 ? ["--mobile"] : [])]);
  const state = evaluate(`(() => {
    const nav = visible('nav[aria-label="Primary navigation"]');
    const brand = header?.querySelector('a[aria-label="DeBro"]');
    const search = header?.querySelector('button[aria-label="Search assets"]');
    const account = header?.querySelector('button[aria-label="Account"]');
    return {
      overflow: document.documentElement.scrollWidth > innerWidth,
      active: nav?.querySelector('[aria-current="page"]')?.textContent.trim(),
      navBottom: nav?.getBoundingClientRect().bottom,
      brandHome: brand?.getAttribute('href') === '/' && !!brand.getClientRects().length,
      searchEnabled: search?.matches(':enabled[aria-haspopup="dialog"]') && !!search.getClientRects().length,
      accountCollapsed: account?.matches(':enabled[aria-expanded="false"]') && !!account.getClientRects().length,
      watchlistDisabled: [...(nav?.querySelectorAll('button:disabled') ?? [])].some(button => button.textContent.trim() === 'Watchlist'),
    };
  })()`);
  assert.equal(state.overflow, false);
  assert.equal(state.active, "Home");
  assert.equal(state.brandHome, true);
  assert.equal(state.searchEnabled, true);
  assert.equal(state.accountCollapsed, true);
  assert.equal(state.watchlistDisabled, true);
  if (width < 641) assert.equal(Math.round(state.navBottom), height);
  run("eval", ["--expression", "document.activeElement.blur()"]);
  copyFileSync(run("screenshot").path, `${directory}/${name}.png`);

  const accountTrigger = 'button[aria-label="Account"]';
  activate(accountTrigger);
  assert.deepEqual(evaluate(`(() => {
    const trigger = header.querySelector(${JSON.stringify(accountTrigger)});
    const menu = header.querySelector('#' + trigger.getAttribute('aria-controls'));
    const buttons = [...(menu?.querySelectorAll('button') ?? [])];
    return {
      expanded: trigger.getAttribute('aria-expanded'),
      menuVisible: !!menu?.getClientRects().length,
      depositDisabled: buttons.some(button => button.textContent.trim() === 'Deposit funds' && button.disabled),
      signOutEnabled: buttons.some(button => button.textContent.trim() === 'Sign out' && !button.disabled),
    };
  })()`), { expanded: "true", menuVisible: true, depositDisabled: true, signOutEnabled: true });
  run("keypress", ["--key", "Escape"]);
  assert.ok(evaluate(`document.activeElement === header.querySelector(${JSON.stringify(accountTrigger)} + '[aria-expanded="false"]') && !header.querySelector('#account-options')`));

  const previousScroll = evaluate("document.body.style.overflow");
  activate(".broker-searchTrigger");
  const modal = evaluate(`(() => {
    const dialog = header.querySelector('.broker-searchDialog');
    return {
      open: dialog.open,
      value: dialog.querySelector('input[type="search"]').value,
      results: dialog.querySelectorAll('.broker-searchResult').length,
      focus: document.activeElement.id,
      scroll: document.body.style.overflow,
      rect: dialog.getBoundingClientRect().toJSON(),
    };
  })()`);
  assert.equal(modal.open, true);
  assert.equal(modal.value, "");
  assert.equal(modal.results, 0);
  assert.equal(modal.focus, "global-asset-search");
  assert.equal(modal.scroll, "hidden");
  assert.ok(modal.rect.left > 0 && modal.rect.right < width);
  if (width === 1440) assert.equal(modal.rect.width, 460);
  copyFileSync(run("screenshot").path, `${directory}/${name}-search.png`);
  run("keypress", ["--key", "Tab"]);
  assert.ok(evaluate("document.activeElement.matches('.broker-searchDialog .broker-dialogHeading button')"));
  run("keypress", ["--key", "Shift+Tab"]);
  assert.equal(evaluate("document.activeElement.id"), "global-asset-search");
  run("keypress", ["--key", "Escape"]);
  assert.deepEqual(evaluate(`({closed:!header.querySelector('.broker-searchDialog').open,focus:document.activeElement.getAttribute('aria-label'),scroll:document.body.style.overflow})`), { closed: true, focus: "Search assets", scroll: previousScroll });
  results.push({ name, width, height, ...state, accountMenu: "pass", modalWidth: modal.rect.width, keyboardFocusAndEscape: "pass" });
}
writeFileSync(`${directory}/browser-checks.json`, JSON.stringify(results, null, 2) + "\n");
console.log("Pass: responsive authenticated Home, account menu, disabled deposit and Watchlist, and search modal keyboard and scroll behavior at three viewport sizes.");
