// Discover visual evidence. Drives the real Orca browser against the isolated
// offline-fixture server (127.0.0.1:3199). No real credentials or services.
// Usage: node scripts/capture-discover-evidence.mjs <orcaPageId> [mode]
//   mode: default | catalog-empty | unavailable
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";

const page = process.argv[2];
if (!page) throw new Error("Pass the Orca browser page id");
const mode = process.argv[3] ?? "default";
if (!["default", "catalog-empty", "unavailable"].includes(mode)) {
  throw new Error(`Unknown evidence mode: ${mode}`);
}
const dir = "docs/evidence/discover-redesign";
const shots = `${dir}/screenshots`;
mkdirSync(shots, { recursive: true });

const cli = process.env.ORCA_CLI_COMMAND || "orca";
function run(command, args = []) {
  const reply = JSON.parse(execFileSync(cli, [command, "--page", page, ...args, "--json"], { encoding: "utf8", maxBuffer: 8_000_000 }));
  if (!reply.ok) throw new Error(`${command}: ${JSON.stringify(reply.error)}`);
  return reply.result;
}
function evaluate(expression) {
  return JSON.parse(run("eval", ["--expression", `JSON.stringify(${expression})`]).result);
}
function act(expression) {
  run("eval", ["--expression", `(() => { ${expression} })()`]);
}
async function settle(expression, tries = 100, interval = 150) {
  for (let i = 0; i < tries; i++) {
    if (evaluate(expression)) return true;
    await new Promise((resolve) => setTimeout(resolve, interval));
  }
  return false;
}
function goto(path) {
  run("goto", ["--url", `http://127.0.0.1:3199${path}`]);
}
function shot(name) {
  copyFileSync(run("screenshot").path, `${shots}/${name}.png`);
}
function viewport(width, height, mobile = false) {
  run("viewport", ["--width", String(width), "--height", String(height), ...(mobile ? ["--mobile"] : [])]);
  try {
    run("eval", ["--expression", "window.dispatchEvent(new Event('resize'))"]);
  } catch { /* no document yet */ }
}

// Next.js keeps an offscreen copy of the route tree inside [hidden]; every
// assertion is scoped to the single visible Discover panel.
const PANEL =
  "[...document.querySelectorAll('.discover-panel')].filter((p) => !p.closest('[hidden]'))[0]";

const FREEZE = "window.__discoverRealNow=window.__discoverRealNow||Date.now;window.__discoverFrozenT=Date.now();Date.now=()=>window.__discoverFrozenT";
const UNFREEZE = "if(window.__discoverRealNow){Date.now=window.__discoverRealNow;delete window.__discoverRealNow;delete window.__discoverFrozenT}";

function readyExpression(scenario) {
  const panel = `(${PANEL})`;
  if (scenario.expect === "rows") {
    const stale = scenario.stale ? `${panel}.querySelector('.discover-stale')` : "true";
    const priced = scenario.priced ? `${panel}.querySelector('.discover-price')` : "true";
    return `(() => {
      const p = ${panel};
      if (!p) return false;
      if (p.querySelector('.discover-loading')) return false;
      const rows = p.querySelectorAll('.discover-desktop tbody tr, .discover-mobile-list > li');
      if (!rows.length) return false;
      if (!${stale}) return false;
      if (!${priced}) return false;
      return true;
    })()`;
  }
  const title = { "filtered-empty": "No assets found", "catalog-empty": "No assets available", unavailable: "Market data unavailable" }[
    scenario.expect
  ];
  return `(() => {
    const p = ${panel};
    if (!p) return false;
    const state = p.querySelector('.ds-state');
    return !!state && state.textContent.includes(${JSON.stringify(title)});
  })()`;
}

function measure() {
  return evaluate(`(() => {
    const p = ${PANEL};
    if (!p) return null;
    const q = (selector) => p.querySelector(selector);
    const panel = p.getBoundingClientRect();
    const search = q('.discover-search .ds-input');
    const refresh = q('.discover-refresh');
    const toolbar = q('.discover-toolbar');
    const desktop = q('.discover-desktop');
    const mobile = q('.discover-mobile');
    const desktopVisible = !!desktop && getComputedStyle(desktop).display !== 'none';
    const mobileVisible = !!mobile && getComputedStyle(mobile).display !== 'none';
    const table = q('.discover-table');
    const ths = table ? [...table.querySelectorAll('thead th')] : [];
    const bodyRows = table ? [...table.querySelectorAll('tbody tr')] : [];
    const mobileRows = [...p.querySelectorAll('.discover-mobile-list > li')];
    const lastCell = table ? table.querySelector('tbody tr td:last-child') : null;
    const state = q('.ds-state');
    const pagination = q('.ds-pagination__summary');
    const controlsGroup = q('.ds-pagination__controls');
    const controls = p.querySelectorAll('.ds-pagination__controls button');
    const disclosure = q('details.discover-disclosure');
    const label = q('.discover-search .ds-field__label');
    const searchRect = search ? search.getBoundingClientRect() : null;
    const refreshRect = refresh ? refresh.getBoundingClientRect() : null;
    const meta = q('.discover-mobile-meta');
    const identityText = q('.discover-mobile-main .broker-identity > span:last-child');
    const visibleLogo = desktopVisible ? desktop.querySelector('.broker-assetLogo') : p.querySelector('.discover-mobile-list .broker-assetLogo');
    const sortSelect = q('#discover-sort');
    const sortStyle = sortSelect ? getComputedStyle(sortSelect) : null;
    const mobileList = q('.discover-mobile-list');
    const mobileMetaRows = mobileList ? [...mobileList.querySelectorAll('li')] : [];
    const metaRow = mobileMetaRows.find((li) => li.querySelector('.discover-mobile-meta'));
    const metaFreeRow = mobileMetaRows.find((li) => !li.querySelector('.discover-mobile-meta'));
    let metaTextLeft = null;
    if (meta) {
      const range = document.createRange();
      range.selectNodeContents(meta);
      const rect = range.getBoundingClientRect();
      if (rect.width > 0) metaTextLeft = rect.left;
    }
    return {
      url: location.pathname + location.search,
      innerWidth: window.innerWidth,
      visiblePanels: [...document.querySelectorAll('.discover-panel')].filter((e) => !e.closest('[hidden]')).length,
      heading: document.querySelector('main h1')?.textContent ?? null,
      panelWidth: Math.round(panel.width),
      panelPadding: getComputedStyle(p).padding,
      panelRadius: getComputedStyle(p).borderRadius,
      panelBackground: getComputedStyle(p).backgroundColor,
      toolbarDirection: toolbar ? getComputedStyle(toolbar).flexDirection : null,
      categories: [...p.querySelectorAll('.discover-toolbar .ds-chip')].map((e) => e.textContent.trim()),
      selectedCategory: q('.discover-toolbar .ds-chip[aria-pressed="true"]')?.textContent.trim() ?? null,
      searchWidth: search ? Math.round(search.getBoundingClientRect().width) : null,
      searchHeight: search ? Math.round(search.getBoundingClientRect().height) : null,
      searchPlaceholder: q('#discover-search')?.getAttribute('placeholder') ?? null,
      searchLabelHidden: label ? getComputedStyle(label).position === 'absolute' : null,
      refreshWidth: refresh ? Math.round(refresh.getBoundingClientRect().width) : null,
      refreshHeight: refresh ? Math.round(refresh.getBoundingClientRect().height) : null,
      refreshLabel: refresh?.getAttribute('aria-label') ?? null,
      desktopVisible,
      mobileVisible,
      tableColumns: ths.length,
      priceHeaderInteractive: !!(ths[3] && ths[3].querySelector('button')),
      sortableHeaders: table ? table.querySelectorAll('thead th button').length : 0,
      sortArrows: table ? table.querySelectorAll('.ds-sortable-header__arrow').length : 0,
      ariaSort: ths.map((th) => th.getAttribute('aria-sort')),
      rowCount: desktopVisible ? bodyRows.length : mobileRows.length,
      firstHref: (desktopVisible ? bodyRows[0]?.querySelector('a')?.getAttribute('href') : mobileRows[0]?.querySelector('a')?.getAttribute('href')) ?? null,
      priceAlign: lastCell ? getComputedStyle(lastCell).textAlign : null,
      rowHeight: desktopVisible && bodyRows[0] ? Math.round(bodyRows[0].getBoundingClientRect().height) : (mobileRows[0] ? Math.round(mobileRows[0].getBoundingClientRect().height) : null),
      logoSize: visibleLogo ? Math.round(visibleLogo.getBoundingClientRect().width) : null,
      searchGap: searchRect && refreshRect ? Math.round(refreshRect.left - searchRect.right) : null,
      metaPadding: meta ? getComputedStyle(meta).paddingInlineStart : null,
      metaAligned: metaTextLeft === null || !identityText || Math.abs(metaTextLeft - identityText.getBoundingClientRect().left) <= 1,
      mobileMetaCount: mobileList ? mobileList.querySelectorAll('.discover-mobile-meta').length : 0,
      mobileMissingMetaCount: mobileList
        ? [...mobileList.querySelectorAll('.ds-visually-hidden')].filter((e) => e.textContent.trim() === 'Type and market unavailable').length
        : 0,
      metaRowHeight: metaRow ? Math.round(metaRow.getBoundingClientRect().height) : null,
      metaFreeRowHeight: metaFreeRow ? Math.round(metaFreeRow.getBoundingClientRect().height) : null,
      controlsVisible: !!controlsGroup,
      sortHeight: sortSelect ? Math.round(sortSelect.getBoundingClientRect().height) : null,
      sortRadius: sortStyle?.borderRadius ?? null,
      sortBackground: sortStyle?.backgroundColor ?? null,
      sortFontSize: sortStyle?.fontSize ?? null,
      sortFontWeight: sortStyle?.fontWeight ?? null,
      sortBorderTopWidth: sortStyle?.borderTopWidth ?? null,
      sortBorderBottomWidth: sortStyle?.borderBottomWidth ?? null,
      sortAppearance: sortStyle?.appearance ?? null,
      unavailableDescriptions: [...p.querySelectorAll('.ds-visually-hidden')].map((e) => e.textContent.trim()).filter(Boolean),
      stateTitle: state?.querySelector('.ds-state__title')?.textContent ?? null,
      stateDescription: state?.querySelector('.ds-state__description')?.textContent ?? null,
      hasRetry: !!state && /Retry/.test(state.textContent),
      hasReset: !!state && /Reset filters/.test(state.textContent),
      paginationText: pagination?.textContent.trim() ?? null,
      prevDisabled: controls[0]?.disabled ?? null,
      nextDisabled: controls[1]?.disabled ?? null,
      disclosureOpen: disclosure?.open ?? null,
      disclosureSummary: disclosure?.querySelector('summary')?.textContent.trim() ?? null,
      staleText: q('.discover-stale')?.textContent.trim() ?? null,
      sortSelectValue: q('#discover-sort')?.value ?? null,
      sortOptions: q('#discover-sort') ? [...q('#discover-sort').options].map((o) => o.textContent.trim()) : [],
      docOverflow: document.documentElement.scrollWidth > window.innerWidth,
      mobilePriceClipped: [...p.querySelectorAll('.discover-mobile-price')].some((e) => e.scrollWidth > e.clientWidth + 1),
      searchFits: !search || search.getBoundingClientRect().right <= panel.right + 1,
    };
  })()`);
}

function measureClearance() {
  act("window.scrollTo(0, document.documentElement.scrollHeight)");
  const value = evaluate(`(() => {
    const p = ${PANEL};
    const shell = p && p.closest('.shell');
    const nav = shell && [...shell.querySelectorAll('.shell-mobile-nav')].find((n) => !n.closest('[hidden]'));
    const content = p?.querySelector('details.discover-disclosure') ?? p;
    const navRect = nav && nav.getBoundingClientRect();
    const contentRect = content && content.getBoundingClientRect();
    return navRect && contentRect && navRect.height > 0 ? {
      contentBottom: Math.round(contentRect.bottom),
      navTop: Math.round(navRect.top),
    } : null;
  })()`);
  act("window.scrollTo(0, 0)");
  return value;
}

const scenarios = {
  default: [
    { name: "discover-1440", width: 1440, height: 900, path: "/design-preview/discover", expect: "rows", priced: true, layout: "desktop", rows: 25, pagination: "1–25 of 30 assets", controlsVisible: true, sort: "asset:ascending", prevDisabled: true, nextDisabled: false },
    { name: "discover-1024", width: 1024, height: 900, path: "/design-preview/discover", expect: "rows", priced: true, layout: "desktop", rows: 25, pagination: "1–25 of 30 assets", controlsVisible: true, sort: "asset:ascending", prevDisabled: true, nextDisabled: false },
    { name: "discover-390", width: 390, height: 844, path: "/design-preview/discover", expect: "rows", priced: true, layout: "mobile", rows: 25, pagination: "1–25 of 30 assets", controlsVisible: true, sort: "asset:ascending", prevDisabled: true, nextDisabled: false },
    { name: "discover-320", width: 320, height: 844, path: "/design-preview/discover", expect: "rows", priced: true, layout: "mobile", rows: 25, pagination: "1–25 of 30 assets", controlsVisible: true, sort: "asset:ascending", prevDisabled: true, nextDisabled: false },
    { name: "discover-filtered-1440", width: 1440, height: 900, path: "/design-preview/discover?category=etf", expect: "rows", layout: "desktop", rows: 1, pagination: "1 asset", controlsVisible: false, sort: "asset:ascending", selectedCategory: "ETFs", firstHref: "/design-preview/assets/spyx" },
    { name: "discover-search-1440", width: 1440, height: 900, path: "/design-preview/discover?q=aapl", expect: "rows", priced: true, layout: "desktop", rows: 1, pagination: "1 asset", controlsVisible: false, sort: "asset:ascending", firstHref: "/design-preview/assets/aaplx" },
    { name: "discover-sorted-1440", width: 1440, height: 900, path: "/design-preview/discover?sort=market&direction=descending", expect: "rows", priced: true, layout: "desktop", rows: 25, pagination: "1–25 of 30 assets", controlsVisible: true, sort: "market:descending", firstHref: "/design-preview/assets/spyx", prevDisabled: true, nextDisabled: false },
    { name: "discover-page2-1440", width: 1440, height: 900, path: "/design-preview/discover?page=2", expect: "rows", layout: "desktop", rows: 5, pagination: "26–30 of 30 assets", controlsVisible: true, sort: "asset:ascending", prevDisabled: false, nextDisabled: true },
    { name: "discover-empty-1440", width: 1440, height: 900, path: "/design-preview/discover?q=zzzz", expect: "filtered-empty", layout: "desktop", stateTitle: "No assets found", stateDescription: "Try a different search or reset your filters." },
    { name: "discover-missing-1440", width: 1440, height: 900, path: "/design-preview/discover?q=TEST00", expect: "rows", layout: "desktop", rows: 1, pagination: "1 asset", controlsVisible: false, missing: true },
    { name: "discover-stale-1440", width: 1440, height: 900, path: "/design-preview/discover", expect: "rows", priced: true, layout: "desktop", rows: 25, pagination: "1–25 of 30 assets", controlsVisible: true, stale: true, waitMs: 66_000 },
  ],
  "catalog-empty": [
    { name: "discover-catalog-empty-1440", width: 1440, height: 900, path: "/design-preview/discover", expect: "catalog-empty", layout: "desktop", stateTitle: "No assets available" },
  ],
  unavailable: [
    { name: "discover-unavailable-1440", width: 1440, height: 900, path: "/design-preview/discover", expect: "unavailable", layout: "desktop", stateTitle: "Market data unavailable", stateDescription: "Asset data could not be loaded." },
  ],
};

const results = [];
for (const scenario of scenarios[mode]) {
  viewport(scenario.width, scenario.height, scenario.width <= 900);
  goto(scenario.path);
  // `goto` reloads the document and resets the emulated viewport; re-apply it
  // and wait for innerWidth before settling.
  viewport(scenario.width, scenario.height, scenario.width <= 900);
  if (!(await settle(`Math.abs(window.innerWidth - ${scenario.width}) <= 2`))) {
    throw new Error(`${scenario.name}: viewport did not apply (${evaluate("window.innerWidth")})`);
  }
  if (scenario.waitMs) await new Promise((resolve) => setTimeout(resolve, scenario.waitMs));
  if (!(await settle(readyExpression(scenario), 120))) {
    throw new Error(`${scenario.name}: panel did not reach the expected ${scenario.expect} state`);
  }
  if (scenario.stale && !(await settle(`!!(${PANEL})?.querySelector('.discover-stale')`, 40, 500))) {
    throw new Error(`${scenario.name}: stale warning did not appear`);
  }
  await new Promise((resolve) => setTimeout(resolve, 250));
  act(FREEZE);
  shot(scenario.name);

  const state = measure();
  if (!state) throw new Error(`${scenario.name}: panel could not be measured`);
  if (state.visiblePanels !== 1) throw new Error(`${scenario.name}: expected one visible panel, got ${state.visiblePanels}`);
  if (state.heading !== "Discover") throw new Error(`${scenario.name}: heading ${state.heading}`);
  if (state.docOverflow) throw new Error(`${scenario.name}: document overflow`);
  if (state.mobilePriceClipped) throw new Error(`${scenario.name}: mobile price clipped`);
  if (!state.searchFits) throw new Error(`${scenario.name}: search escapes the panel`);
  if (state.panelRadius !== "12px") throw new Error(`${scenario.name}: panel radius ${state.panelRadius}`);
  if (state.panelBackground !== "rgb(250, 250, 250)") throw new Error(`${scenario.name}: panel background ${state.panelBackground}`);
  if (state.panelPadding !== "16px") throw new Error(`${scenario.name}: panel padding ${state.panelPadding}`);
  if (state.refreshWidth !== 40 || state.refreshHeight !== 40) throw new Error(`${scenario.name}: refresh is not 40px`);
  if (state.refreshLabel !== "Refresh market data") throw new Error(`${scenario.name}: refresh label ${state.refreshLabel}`);
  if (state.searchPlaceholder !== "Search assets") throw new Error(`${scenario.name}: search placeholder ${state.searchPlaceholder}`);
  if (state.searchGap !== null && state.searchGap < 6) throw new Error(`${scenario.name}: search/refresh gap ${state.searchGap}`);
  if (state.disclosureOpen !== false) throw new Error(`${scenario.name}: disclosure not collapsed`);
  if (state.disclosureSummary !== "Market data information") throw new Error(`${scenario.name}: disclosure summary ${state.disclosureSummary}`);

  if (scenario.layout === "desktop") {
    if (state.panelWidth < 680) throw new Error(`${scenario.name}: panel ${state.panelWidth}px below desktop threshold`);
    if (state.toolbarDirection !== "row") throw new Error(`${scenario.name}: toolbar direction ${state.toolbarDirection}`);
    if (state.searchWidth !== 260) throw new Error(`${scenario.name}: search width ${state.searchWidth}`);
  } else {
    if (state.panelWidth >= 680) throw new Error(`${scenario.name}: panel ${state.panelWidth}px above mobile threshold`);
    if (state.toolbarDirection !== "column") throw new Error(`${scenario.name}: toolbar direction ${state.toolbarDirection}`);
    if (state.searchWidth < 200) throw new Error(`${scenario.name}: search not full width (${state.searchWidth})`);
  }

  if (scenario.expect === "rows") {
    if (state.sortOptions.length !== 6) throw new Error(`${scenario.name}: expected six mobile sort options`);
    if (scenario.layout === "desktop") {
      if (!state.desktopVisible || state.mobileVisible) throw new Error(`${scenario.name}: desktop projection not shown`);
      if (state.tableColumns !== 4) throw new Error(`${scenario.name}: expected four columns`);
      if (state.priceHeaderInteractive) throw new Error(`${scenario.name}: Price header is interactive`);
      if (state.sortableHeaders !== 3) throw new Error(`${scenario.name}: expected three sortable headers`);
      if (state.sortArrows !== 1) throw new Error(`${scenario.name}: expected one sort arrow, got ${state.sortArrows}`);
      if (state.priceAlign !== "right") throw new Error(`${scenario.name}: price alignment ${state.priceAlign}`);
      if (state.rowHeight !== null && state.rowHeight < 56) throw new Error(`${scenario.name}: row height ${state.rowHeight}`);
      if (state.logoSize !== null && state.logoSize !== 32) throw new Error(`${scenario.name}: logo size ${state.logoSize}`);
      if (state.ariaSort.filter(Boolean).length !== 3) throw new Error(`${scenario.name}: aria-sort coverage`);
    } else {
      if (!state.mobileVisible || state.desktopVisible) throw new Error(`${scenario.name}: mobile projection not shown`);
      if (state.logoSize !== null && state.logoSize !== 32) throw new Error(`${scenario.name}: mobile logo size ${state.logoSize}`);
      if (state.metaPadding !== "40px") throw new Error(`${scenario.name}: mobile meta padding ${state.metaPadding}`);
      if (!state.metaAligned) throw new Error(`${scenario.name}: mobile Type/Market line is not aligned with the identity`);
      if (state.mobileMetaCount + state.mobileMissingMetaCount !== state.rowCount) throw new Error(`${scenario.name}: metadata line count does not match the rows`);
      if (state.metaRowHeight !== null && state.metaFreeRowHeight !== null && state.metaFreeRowHeight >= state.metaRowHeight) throw new Error(`${scenario.name}: missing metadata still reserves vertical space`);
      if (state.sortHeight !== 36) throw new Error(`${scenario.name}: sort select height ${state.sortHeight}`);
      if (!/^9999px/u.test(state.sortRadius ?? "")) throw new Error(`${scenario.name}: sort select radius ${state.sortRadius}`);
      if (state.sortBackground !== "rgb(230, 231, 235)") throw new Error(`${scenario.name}: sort select background ${state.sortBackground}`);
      if (state.sortFontSize !== "13px") throw new Error(`${scenario.name}: sort select font size ${state.sortFontSize}`);
      if (state.sortFontWeight !== "500") throw new Error(`${scenario.name}: sort select font weight ${state.sortFontWeight}`);
      if (state.sortBorderTopWidth !== "0px" || state.sortBorderBottomWidth !== "1px") throw new Error(`${scenario.name}: sort select boundary ${state.sortBorderTopWidth}/${state.sortBorderBottomWidth}`);
      if (state.sortAppearance === "none") throw new Error(`${scenario.name}: native select appearance was removed`);
      const clearance = measureClearance();
      if (!clearance) throw new Error(`${scenario.name}: clearance could not be measured`);
      if (clearance.contentBottom > clearance.navTop) throw new Error(`${scenario.name}: content obscured by mobile nav`);
      results.push({ label: `${scenario.name}-clearance`, ...clearance });
    }
    if (scenario.rows !== undefined && state.rowCount !== scenario.rows) throw new Error(`${scenario.name}: expected ${scenario.rows} rows, got ${state.rowCount}`);
    if (scenario.pagination && state.paginationText !== scenario.pagination) throw new Error(`${scenario.name}: pagination ${state.paginationText}`);
    if (scenario.controlsVisible !== undefined && state.controlsVisible !== scenario.controlsVisible) throw new Error(`${scenario.name}: pagination controls visible ${state.controlsVisible}`);
    if (state.controlsVisible === false && (state.prevDisabled !== null || state.nextDisabled !== null)) throw new Error(`${scenario.name}: controls remain present on a single page`);
    if (scenario.prevDisabled !== undefined && state.prevDisabled !== scenario.prevDisabled) throw new Error(`${scenario.name}: previous disabled ${state.prevDisabled}`);
    if (scenario.nextDisabled !== undefined && state.nextDisabled !== scenario.nextDisabled) throw new Error(`${scenario.name}: next disabled ${state.nextDisabled}`);
    if (scenario.sort && state.sortSelectValue !== scenario.sort) throw new Error(`${scenario.name}: sort selector ${state.sortSelectValue}`);
    if (scenario.selectedCategory && state.selectedCategory !== scenario.selectedCategory) throw new Error(`${scenario.name}: selected category ${state.selectedCategory}`);
    if (scenario.firstHref && state.firstHref !== scenario.firstHref) throw new Error(`${scenario.name}: first link ${state.firstHref}`);
    if (scenario.stale && state.staleText !== "Showing older market data.") throw new Error(`${scenario.name}: stale warning ${state.staleText}`);
    if (scenario.missing) {
      for (const description of ["Type unavailable", "Market unavailable", "Price unavailable"]) {
        if (!state.unavailableDescriptions.includes(description)) throw new Error(`${scenario.name}: missing ${description}`);
      }
      if ((state.paginationText ?? "").includes("0 asset")) throw new Error(`${scenario.name}: missing values reported as zero`);
    }
  } else {
    if (state.desktopVisible || state.mobileVisible) throw new Error(`${scenario.name}: table shown in a non-data state`);
    if (state.stateTitle !== scenario.stateTitle) throw new Error(`${scenario.name}: state title ${state.stateTitle}`);
    if (scenario.stateDescription && state.stateDescription !== scenario.stateDescription) throw new Error(`${scenario.name}: state description ${state.stateDescription}`);
    if (state.paginationText) throw new Error(`${scenario.name}: misleading result count shown`);
    if (scenario.expect === "filtered-empty" && !state.hasReset) throw new Error(`${scenario.name}: Reset filters missing`);
    if (scenario.expect === "unavailable" && !state.hasRetry) throw new Error(`${scenario.name}: Retry missing`);
  }

  if (scenario.name === "discover-1440") {
    // Expanded disclosure: the only explanatory copy lives here.
    act("const d=[...document.querySelectorAll('.discover-disclosure')].find((e)=>!e.closest('[hidden]')); d.open=true; d.scrollIntoView({block:'center'})");
    await new Promise((resolve) => setTimeout(resolve, 350));
    const disclosure = evaluate(`(() => {
      const d = [...document.querySelectorAll('.discover-disclosure')].find((e) => !e.closest('[hidden]'));
      return d ? d.textContent : null;
    })()`);
    for (const expected of [
      "Official xStocks asset data",
      "Stage API · Devnet",
      "Catalog checked:",
      "Catalog check time, not a price timestamp.",
      "Reference prices only, not executable quotes. Source timestamps are not provided.",
      "Market identifies the underlying exchange.",
    ]) {
      if (!disclosure?.includes(expected)) throw new Error(`discover-1440: disclosure missing ${expected}`);
    }
    shot("discover-disclosure-1440");
    results.push({
      label: "discover-disclosure-1440",
      open: true,
      hasSource: disclosure.includes("Official xStocks asset data · Stage API · Devnet"),
      hasCatalogCheck: disclosure.includes("Catalog check time, not a price timestamp."),
      hasPriceNote: disclosure.includes("Reference prices only, not executable quotes. Source timestamps are not provided."),
      hasMarketNote: disclosure.includes("Market identifies the underlying exchange."),
    });
    act("const d=[...document.querySelectorAll('.discover-disclosure')].find((e)=>!e.closest('[hidden]')); d.open=false; window.scrollTo(0,0)");

    // Keyboard and accessible-name checks (rule inspection because the automated
    // tab is not OS-focused, so :focus-visible cannot match live).
    const keyboard = evaluate(`(() => {
      const p = ${PANEL};
      const link = p.querySelector('.discover-table tbody a');
      const sort = p.querySelector('.ds-sortable-header');
      link?.focus();
      const rules = [...document.styleSheets].flatMap((sheet) => {
        try { return [...sheet.cssRules]; } catch { return []; }
      }).map((rule) => rule.cssText);
      return {
        linkFocusable: link?.tagName === 'A' && link.tabIndex === 0,
        linkFocused: document.activeElement === link,
        sortIsButton: sort?.tagName === 'BUTTON',
        sortLabel: sort?.getAttribute('aria-label') ?? null,
        linkFocusRule: rules.some((text) => text.includes('ds-financial-table tbody a:focus-visible')),
        sortFocusRule: rules.some((text) => text.includes('ds-sortable-header:focus-visible')),
        selectFocusRule: rules.some((text) => text.includes('discover-sort__select:focus-visible')),
        mobileSelectLabelled: !!p.querySelector('label[for="discover-sort"]'),
      };
    })()`);
    if (!keyboard.linkFocusable || !keyboard.linkFocused) throw new Error("discover-1440: asset link is not focusable");
    if (!keyboard.sortIsButton || !keyboard.sortLabel) throw new Error("discover-1440: sortable header is not an accessible button");
    if (!keyboard.linkFocusRule || !keyboard.sortFocusRule) throw new Error("discover-1440: visible focus rule missing");
    if (!keyboard.selectFocusRule) throw new Error("discover-1440: mobile sort select focus rule missing");
    if (!keyboard.mobileSelectLabelled) throw new Error("discover-1440: mobile sort select lacks a label");
    results.push({ label: "discover-keyboard-1440", ...keyboard });
  }
  act(UNFREEZE);
  results.push({ label: scenario.name, width: scenario.width, height: scenario.height, ...state });
}

writeFileSync(`${dir}/checks-${mode}.json`, JSON.stringify(results, null, 2) + "\n");
console.log(`Captured ${results.length} Discover checks for mode ${mode}.`);
