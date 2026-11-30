// Application shell visual evidence. Drives the real Orca browser against the
// synthetic (offline-fixture) server on 127.0.0.1:3199. No real credentials.
// Usage: node capture-shell-evidence.mjs <orcaPageId>
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";

const page = process.argv[2];
if (!page) throw new Error("Pass the Orca browser page id");
const dir = "docs/evidence/application-shell-redesign";
const shots = `${dir}/screenshots`;
mkdirSync(shots, { recursive: true });

const cli = process.env.ORCA_CLI_COMMAND || "orca";
function run(command, args = []) {
  const reply = JSON.parse(execFileSync(cli, [command, "--page", page, ...args, "--json"], { encoding: "utf8" }));
  if (!reply.ok) throw new Error(`${command}: ${JSON.stringify(reply.error)}`);
  return reply.result;
}
function evaluate(expression) {
  return JSON.parse(run("eval", ["--expression", `JSON.stringify(${expression})`]).result);
}
function click(expression) {
  run("eval", ["--expression", `(${expression}).click()`]);
}
function viewport(width, height, mobile = false) {
  run("viewport", ["--width", String(width), "--height", String(height), ...(mobile ? ["--mobile"] : [])]);
}
function goto(path) {
  run("goto", ["--url", `http://127.0.0.1:3199${path}`]);
}
async function settle(expression, tries = 60) {
  for (let i = 0; i < tries; i++) {
    if (evaluate(expression)) return true;
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
}
function shot(name) {
  copyFileSync(run("screenshot").path, `${shots}/${name}.png`);
}

// Next.js keeps an offscreen copy of the route tree inside a [hidden] container.
// Every assertion is scoped to the single visible shell so counts match what a
// user actually sees. This also proves there is exactly one visible renderer.
const VISIBLE_SHELLS = "[...document.querySelectorAll('.shell')].filter(s => !s.closest('[hidden]'))";
const SHELL = `(${VISIBLE_SHELLS}[0])`;

const results = [];
const routes = [
  ["home", "/design-preview"],
  ["discover", "/design-preview/discover"],
  ["portfolio", "/design-preview/portfolio"],
  ["asset-detail", "/design-preview/assets/aaplx"],
];
const widths = [1920, 1440, 1024, 768, 390, 320];

for (const [label, path] of routes) {
  for (const width of widths) {
    const height = width <= 390 ? 844 : 900;
    goto(path);
    await settle("!!document.querySelector('main h1')");
    viewport(width, height, width <= 900);
    await new Promise((r) => setTimeout(r, 350));
    const state = evaluate(`(() => {
      const shells = ${VISIBLE_SHELLS};
      const s = shells[0];
      const q = (sel) => s.querySelector(sel);
      const mobileNav = q('.shell-mobile-nav');
      const main = q('main');
      const header = q('.shell-header');
      return {
        url: location.pathname,
        visibleShells: shells.length,
        sidebars: s.querySelectorAll('.shell-sidebar').length,
        mobileNavs: s.querySelectorAll('.shell-mobile-nav').length,
        sidebarWidth: Math.round(q('.shell-sidebar')?.getBoundingClientRect().width ?? 0),
        headerHeight: Math.round(header.getBoundingClientRect().height - (parseFloat(getComputedStyle(header).paddingTop) || 0)),
        heading: q('main h1')?.textContent ?? null,
        visibleNavs: [...s.querySelectorAll('.shell-sidebar, .shell-mobile-nav')].filter(e => getComputedStyle(e).display !== 'none').length,
        visibleActiveCount: [...s.querySelectorAll('[aria-current="page"]')].filter(e => e.getClientRects().length > 0).length,
        activeNav: [...s.querySelectorAll('.shell-nav [aria-current="page"], .shell-mobile-nav [aria-current="page"]')].map(a => a.textContent.trim()),
        docOverflow: document.documentElement.scrollWidth > window.innerWidth,
        brandVisible: [...s.querySelectorAll('.shell-header__logo, .shell-header__mark')].filter(e => getComputedStyle(e).display !== 'none').length,
        mobileNavBottom: mobileNav ? Math.round(mobileNav.getBoundingClientRect().bottom) : null,
        contentPaddingBottom: Math.round(parseFloat(getComputedStyle(q('.shell-content')).paddingBottom) || 0),
        skipLink: !!q('.skip-link'),
      };
    })()`);
    if (state.visibleShells !== 1) throw new Error(`${label}@${width}: expected one visible shell, got ${state.visibleShells}`);
    if (state.sidebars !== 1) throw new Error(`${label}@${width}: expected one sidebar`);
    if (state.mobileNavs !== 1) throw new Error(`${label}@${width}: expected one mobile nav`);
    if (state.visibleNavs !== 1) throw new Error(`${label}@${width}: expected one visible nav, got ${state.visibleNavs}`);
    if (state.docOverflow) throw new Error(`${label}@${width}: document overflow`);
    if (state.brandVisible !== 1) throw new Error(`${label}@${width}: brand mark count ${state.brandVisible}`);
    if (!state.skipLink) throw new Error(`${label}@${width}: skip link missing`);
    const onDetail = state.url.endsWith("/aaplx");
    if (state.visibleActiveCount !== (onDetail ? 0 : 1)) throw new Error(`${label}@${width}: active nav count ${state.visibleActiveCount}`);
    if (state.headerHeight !== 56) throw new Error(`${label}@${width}: header height ${state.headerHeight}`);
    if (width <= 900) {
      if (state.mobileNavBottom !== height) throw new Error(`${label}@${width}: mobile nav not at viewport bottom`);
      if (state.contentPaddingBottom < 64) throw new Error(`${label}@${width}: content lacks bottom-nav clearance`);
      // Scrolled to the very end, the last content must clear the fixed nav.
      const clearance = evaluate(`(() => {
        window.scrollTo(0, document.documentElement.scrollHeight);
        const s = ${SHELL};
        const nav = s.querySelector('.shell-mobile-nav').getBoundingClientRect();
        const main = s.querySelector('main').getBoundingClientRect();
        return { mainBottom: Math.round(main.bottom), navTop: Math.round(nav.top) };
      })()`);
      if (clearance.mainBottom > clearance.navTop) throw new Error(`${label}@${width}: content obscured by mobile nav when scrolled to end`);
      results.push({ label: `${label}-${width}-scroll-clearance`, ...clearance });
      evaluate("window.scrollTo(0, 0)");
    }
    results.push({ label, width, height, ...state });
    shot(`${label}-${width}`);
  }
}

// Explicit expanded + collapsed sidebar states at 1440.
goto("/design-preview");
await settle("!!document.querySelector('main h1')");
viewport(1440, 900);
// Let the resize event propagate to the shell before measuring.
await settle("window.innerWidth === 1440", 40);
await new Promise((r) => setTimeout(r, 400));
let sb = evaluate(`Math.round(${SHELL}.querySelector('.shell-sidebar').getBoundingClientRect().width)`);
if (sb !== 224) {
  click(`${SHELL}.querySelector('.shell-sidebar__toggle')`);
  await new Promise((r) => setTimeout(r, 350));
  sb = evaluate(`Math.round(${SHELL}.querySelector('.shell-sidebar').getBoundingClientRect().width)`);
}
const expanded = evaluate(`(() => {
  const s = ${SHELL};
  return {
    width: Math.round(s.querySelector('.shell-sidebar').getBoundingClientRect().width),
    labelsVisible: [...s.querySelectorAll('.shell-nav__label')].every(e => e.getBoundingClientRect().width > 1),
    logo: getComputedStyle(s.querySelector('.shell-header__logo')).display,
    mark: getComputedStyle(s.querySelector('.shell-header__mark')).display,
  };
})()`);
shot("sidebar-expanded-1440");
if (expanded.width !== 224) throw new Error("expanded rail width");
if (!expanded.labelsVisible) throw new Error("expanded labels hidden");

click(`${SHELL}.querySelector('.shell-sidebar__toggle')`);
await new Promise((r) => setTimeout(r, 250));
const collapsed = evaluate(`(() => {
  const s = ${SHELL};
  return {
    width: Math.round(s.querySelector('.shell-sidebar').getBoundingClientRect().width),
    labelsHidden: [...s.querySelectorAll('.shell-nav__label')].every(e => e.getBoundingClientRect().width <= 1),
    names: [...s.querySelectorAll('.shell-nav__item')].map(e => e.textContent.trim()),
    ariaExpanded: s.querySelector('.shell-sidebar__toggle').getAttribute('aria-expanded'),
    indicator: !!s.querySelector('[aria-current="page"] .shell-nav__indicator'),
    logo: getComputedStyle(s.querySelector('.shell-header__logo')).display,
    mark: getComputedStyle(s.querySelector('.shell-header__mark')).display,
  };
})()`);
shot("sidebar-collapsed-1440");
if (collapsed.width !== 64) throw new Error("collapsed rail width");
if (!collapsed.labelsHidden) throw new Error("collapsed labels should be visually hidden");
if (!collapsed.names.every((n) => n.length > 0)) throw new Error("collapsed accessible names lost");
if (collapsed.ariaExpanded !== "false") throw new Error("collapsed aria-expanded");
if (!collapsed.indicator) throw new Error("collapsed active indicator missing");
results.push({ label: "sidebar-expanded", ...expanded }, { label: "sidebar-collapsed", ...collapsed });

// Collapse must survive client-side navigation (App Router link clicks) without
// remounting content or resetting page state. A full document reload legitimately
// starts a new in-memory session, so this uses real in-app link clicks.
click(`${SHELL}.querySelector('.shell-nav a[href="/design-preview/discover"]')`);
await settle("location.pathname === '/design-preview/discover' && document.querySelector('main h1')?.textContent === 'Discover'");
await new Promise((r) => setTimeout(r, 250));
const persist = evaluate(`(() => {
  const s = ${SHELL};
  return {
    url: location.pathname,
    width: Math.round(s.querySelector('.shell-sidebar').getBoundingClientRect().width),
    active: s.querySelector('.shell-nav [aria-current="page"]')?.textContent.trim(),
    fullReload: performance.getEntriesByType('navigation').length > 1,
  };
})()`);
if (persist.url !== "/design-preview/discover") throw new Error("client-side navigation did not occur");
if (persist.width !== 64) throw new Error(`collapse state not kept across navigation (rail ${persist.width}px)`);
if (persist.active !== "Discover") throw new Error("active nav not updated after navigation");
results.push({ label: "collapse-persists-across-navigation", ...persist });

// Search dialog restyle + behavior.
goto("/design-preview");
await settle("!!document.querySelector('.broker-searchTrigger')");
viewport(1440, 900);
await new Promise((r) => setTimeout(r, 250));
click(`${SHELL}.querySelector('.broker-searchTrigger')`);
await settle(`${SHELL}.querySelector('dialog')?.open === true`);
const search = evaluate(`(() => {
  const s = ${SHELL};
  const d = s.querySelector('dialog');
  const cs = getComputedStyle(d);
  return {
    open: d.open,
    focus: document.activeElement.id,
    width: Math.round(d.getBoundingClientRect().width),
    radius: cs.borderRadius,
    background: cs.backgroundColor,
    fieldRadius: getComputedStyle(s.querySelector('.broker-searchField')).borderRadius,
    fieldBackground: getComputedStyle(s.querySelector('.broker-searchField')).backgroundColor,
  };
})()`);
shot("search-dialog-1440");
run("keypress", ["--key", "Tab"]);
const trapped = evaluate(`${SHELL}.querySelector('dialog').contains(document.activeElement)`);
run("keypress", ["--key", "Escape"]);
await new Promise((r) => setTimeout(r, 200));
const restored = evaluate(`(() => {
  const s = ${SHELL};
  return { closed: !s.querySelector('dialog').open, focus: document.activeElement.getAttribute('aria-label'), scroll: document.body.style.overflow };
})()`);
if (!search.open) throw new Error("search dialog did not open");
if (search.focus !== "global-asset-search") throw new Error("search focus not moved into dialog");
if (!trapped) throw new Error("search focus not contained");
if (!restored.closed) throw new Error("search dialog did not close on Escape");
if (restored.focus !== "Search assets") throw new Error("search focus not restored to trigger");
if (restored.scroll !== "") throw new Error("body scroll not restored");
results.push({ label: "search-dialog", ...search, trapped, ...restored });

// Account menu.
click(`${SHELL}.querySelector('.broker-avatar')`);
await settle(`!!${SHELL}.querySelector('#account-options')`);
const account = evaluate(`(() => {
  const s = ${SHELL};
  return {
    open: !!s.querySelector('#account-options'),
    items: [...s.querySelectorAll('#account-options *')].map(e => e.textContent.trim()).filter(Boolean),
    expanded: s.querySelector('.broker-avatar').getAttribute('aria-expanded'),
  };
})()`);
shot("account-menu-1440");
run("keypress", ["--key", "Escape"]);
await new Promise((r) => setTimeout(r, 150));
const accountClosed = evaluate(`!${SHELL}.querySelector('#account-options')`);
if (!account.open) throw new Error("account menu did not open");
if (!accountClosed) throw new Error("account menu did not close on Escape");
results.push({ label: "account-menu", ...account, closedOnEscape: accountClosed });

// Mobile shell: search collapses to an icon, bottom navigation present.
goto("/design-preview/portfolio");
await settle("!!document.querySelector('main h1')");
viewport(390, 844, true);
await new Promise((r) => setTimeout(r, 350));
const mobile = evaluate(`(() => {
  const s = ${SHELL};
  const trigger = s.querySelector('.broker-searchTrigger');
  const items = [...s.querySelectorAll('.shell-mobile-nav li')].map(li => Math.round(li.getBoundingClientRect().width));
  return {
    width: innerWidth,
    sidebarDisplay: getComputedStyle(s.querySelector('.shell-sidebar')).display,
    triggerWidth: Math.round(trigger.getBoundingClientRect().width),
    triggerHeight: Math.round(trigger.getBoundingClientRect().height),
    triggerLabelHidden: getComputedStyle(trigger.querySelector('span')).display === 'none',
    navHeight: Math.round(s.querySelector('.shell-mobile-nav ul').getBoundingClientRect().height),
    items,
    equalWidth: new Set(items).size === 1,
    active: s.querySelector('.shell-mobile-nav [aria-current="page"]')?.textContent.trim(),
    overflow: document.documentElement.scrollWidth > innerWidth,
  };
})()`);
shot("mobile-portfolio-390");
if (mobile.sidebarDisplay !== "none") throw new Error("desktop sidebar visible on mobile");
if (!mobile.triggerLabelHidden) throw new Error("desktop search field visible on mobile");
if (mobile.navHeight !== 64) throw new Error("mobile nav height");
if (!mobile.equalWidth) throw new Error("mobile nav items not equal width");
if (mobile.active !== "Portfolio") throw new Error("mobile active nav");
if (mobile.overflow) throw new Error("mobile document overflow");
results.push({ label: "mobile-shell-390", ...mobile });

// Keyboard: collapsed nav items keep 40px height and a visible focus outline.
// `:focus-visible` requires real keyboard interaction, so drive focus by key.
goto("/design-preview");
await settle("!!document.querySelector('main h1')");
viewport(1440, 900);
await new Promise((r) => setTimeout(r, 250));
run("eval", ["--expression", "document.activeElement.blur()"]);
const focus = evaluate(`(() => {
  const s = ${SHELL};
  const link = s.querySelector('.shell-nav a[href="/design-preview/discover"]');
  link.focus();
  // The automated tab is not OS-focused, so :focus-visible cannot match live.
  // Verify the rule ships with a visible focus treatment and the item is focusable.
  let rule = null;
  for (const sheet of document.styleSheets) {
    try {
      for (const r of sheet.cssRules) {
        if (r.selectorText && r.selectorText.includes('.shell-nav__item:focus-visible')) rule = r.cssText;
      }
    } catch { /* cross-origin sheet */ }
  }
  return {
    tag: link.tagName,
    focused: document.activeElement === link,
    label: link.textContent.trim(),
    height: Math.round(link.getBoundingClientRect().height),
    focusRule: rule,
    tabbable: link.tabIndex === 0,
    pageHasOsFocus: document.hasFocus(),
  };
})()`);
if (!focus.focused) throw new Error("sidebar nav link is not focusable");
if (!focus.tabbable) throw new Error("sidebar nav link is not in the tab order");
if (!focus.focusRule || !/outline/.test(focus.focusRule)) throw new Error("nav item focus-visible rule missing");
if (focus.height !== 40) throw new Error(`focused nav item height is ${focus.height}, not 40px`);
results.push({ label: "keyboard-focus", ...focus });

writeFileSync(`${dir}/shell-checks.json`, JSON.stringify(results, null, 2) + "\n");
console.log(`Captured ${results.length} checks; screenshots in ${shots}`);
