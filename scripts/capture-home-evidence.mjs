// Home visual evidence. Drives the real Orca browser against the isolated
// offline-fixture server (127.0.0.1:3199). No real credentials or services.
// Usage: node scripts/capture-home-evidence.mjs <orcaPageId> [label]
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";

const page = process.argv[2];
if (!page) throw new Error("Pass the Orca browser page id");
const label = process.argv[3] ?? "default";
const dir = "docs/evidence/home-redesign";
const shots = `${dir}/screenshots`;
mkdirSync(shots, { recursive: true });

const cli = process.env.ORCA_CLI_COMMAND || "orca";
function run(command, args = []) {
  const reply = JSON.parse(execFileSync(cli, [command, "--page", page, ...args, "--json"], { encoding: "utf8", maxBuffer: 4_000_000 }));
  if (!reply.ok) throw new Error(`${command}: ${JSON.stringify(reply.error)}`);
  return reply.result;
}
function evaluate(expression) {
  return JSON.parse(run("eval", ["--expression", `JSON.stringify(${expression})`]).result);
}
function act(expression) {
  run("eval", ["--expression", `(() => { ${expression} })()`]);
}
async function settle(expression, tries = 80) {
  for (let i = 0; i < tries; i++) {
    if (evaluate(expression)) return true;
    await new Promise((resolve) => setTimeout(resolve, 150));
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
// assertion is scoped to the single visible Home renderer.
const VISIBLE_HOME = "[...document.querySelectorAll('.home')].filter((s) => !s.closest('[hidden]'))[0]";
const HOME = `(${VISIBLE_HOME})`;

function measure() {
  return evaluate(`(() => {
    const home = ${HOME};
    if (!home) return null;
    const q = (selector) => home.querySelector(selector);
    const grid = q('.home-grid');
    const main = q('.home-column--main');
    const aside = q('.home-column--aside');
    const box = (element) => element ? element.getBoundingClientRect() : null;
    const gridBox = box(grid), mainBox = box(main), asideBox = box(aside);
    const columns = grid && getComputedStyle(grid).gridTemplateColumns.split(' ').filter(Boolean);
    return {
      url: location.pathname,
      innerWidth: window.innerWidth,
      visibleHomes: [...document.querySelectorAll('.home')].filter((s) => !s.closest('[hidden]')).length,
      heading: q('.home-heading__title')?.textContent ?? null,
      subtitle: q('.home-heading__subtitle')?.textContent ?? null,
      headingColor: getComputedStyle(q('.home-heading__title')).color,
      investedValue: q('.home-invested__value')?.textContent ?? null,
      investedUnavailable: q('.home-invested__unavailable')?.textContent ?? null,
      investedValueSize: q('.home-invested__value') ? getComputedStyle(q('.home-invested__value')).fontSize : null,
      investedValueWeight: q('.home-invested__value') ? getComputedStyle(q('.home-invested__value')).fontWeight : null,
      hasAllocation: !!q('.home-allocation'),
      allocationLegend: [...home.querySelectorAll('.home-allocation__legend li')].map((item) => item.textContent.trim()),
      positionRows: home.querySelectorAll('.home-positions .home-row').length,
      emptyState: q('.home-empty')?.textContent ?? null,
      marketRows: home.querySelectorAll('.home-market .home-row').length,
      marketTitle: q('#home-market-title')?.textContent ?? null,
      marketAction: q('.home-panel__discover')?.textContent?.trim() ?? null,
      positionLinks: [...home.querySelectorAll('.home-positions .home-row')].map((a) => a.getAttribute('href')),
      marketLinks: [...home.querySelectorAll('.home-market .home-row')].map((a) => a.getAttribute('href')),
      portfolioLink: q('.home-positions .home-panel__link')?.getAttribute('href') ?? null,
      rowMinHeight: q('.home-row') ? Math.round(q('.home-row').getBoundingClientRect().height) : null,
      panels: [...home.querySelectorAll('.home-panel')].map((panel) => ({ className: panel.className, height: Math.round(panel.getBoundingClientRect().height) })),
      gridColumns: columns?.length ?? null,
      gridGap: grid ? getComputedStyle(grid).gap : null,
      gridAlign: grid ? getComputedStyle(grid).alignItems : null,
      gridWidth: gridBox ? Math.round(gridBox.width) : null,
      mainWidth: mainBox ? Math.round(mainBox.width) : null,
      asideWidth: asideBox ? Math.round(asideBox.width) : null,
      mainTop: mainBox ? Math.round(mainBox.top) : null,
      asideTop: asideBox ? Math.round(asideBox.top) : null,
      panelRadius: q('.home-panel') ? getComputedStyle(q('.home-panel')).borderRadius : null,
      panelBackground: q('.home-panel') ? getComputedStyle(q('.home-panel')).backgroundColor : null,
      docOverflow: document.documentElement.scrollWidth > window.innerWidth,
      contentGutter: getComputedStyle(home.closest('.shell-content')).paddingLeft,
      // Every financial value must stay inside its own panel (B1 regression guard):
      // the document can stay overflow-free while text spills past a card edge.
      rowContained: [...home.querySelectorAll('.home-row__amounts')].every((amounts) => {
        const panel = amounts.closest('.home-panel');
        if (!panel) return false;
        const a = amounts.getBoundingClientRect(), p = panel.getBoundingClientRect();
        return a.right <= p.right + 1 && a.left >= p.left - 1;
      }),
      valueOverflow: [...home.querySelectorAll('.home-row__value')].some((value) => value.scrollWidth > value.clientWidth + 1),
    };
  })()`);
}

// Per-mode expected end-state. Readiness waits for this exact settle condition
// instead of a fixed sleep, so reference prices never race the capture and the
// JSON always matches the rendered pixels (B2).
const expectations = {
  default: { marketRows: 1, invested: "zero", allocation: false },
  populated: { marketRows: 4, invested: "value", allocation: true },
  partial: { marketRows: 4, invested: "unavailable", allocation: false },
  unavailable: { marketRows: 4, invested: "unavailable", allocation: false },
  // A catalog outage also prevents portfolio valuation (holdings need verified
  // mints), so the invested panel is unavailable rather than a stale total.
  "catalog-error": { marketRows: 0, invested: "unavailable", allocation: false },
};
const expected = expectations[label];
if (!expected) throw new Error(`Unknown evidence label: ${label}`);

async function settleHome() {
  if (!(await settle(`!!${HOME} && !${HOME}.querySelector('.home-skeleton-list')`))) {
    throw new Error(`${label}: Home did not render`);
  }
  // Wait until the portfolio valuation and every market reference price have
  // reached their final state for this fixture mode.
  const ready = `(() => {
    const home = ${HOME};
    if (!home) return false;
    const value = home.querySelector('.home-invested__value');
    const unavailable = home.querySelector('.home-invested__unavailable');
    const investedOk = ${JSON.stringify(expected.invested)} === 'zero' ? value?.textContent === '$0.00'
      : ${JSON.stringify(expected.invested)} === 'value' ? !!value && value.textContent.startsWith('$')
      : !!unavailable;
    if (!investedOk) return false;
    const allocationOk = (!!home.querySelector('.home-allocation')) === ${expected.allocation};
    if (!allocationOk) return false;
    const rows = home.querySelectorAll('.home-market .home-row');
    if (rows.length !== ${expected.marketRows}) return false;
    // Every market row must show a resolved price or an explicit unavailable
    // marker; an empty amount would mean a price query is still in flight.
    return [...rows].every((row) => (row.querySelector('.home-row__value')?.textContent ?? '').trim().length > 0);
  })()`;
  if (!(await settle(ready, 120))) {
    throw new Error(`${label}: Home did not reach the expected settled state`);
  }
  await new Promise((resolve) => setTimeout(resolve, 250));
}

const results = [];
const widths = [1920, 1440, 1280, 1024, 768, 390, 320];
const prefix = label === "default" ? "home" : `home-${label}`;

for (const width of widths) {
  const height = width <= 390 ? 844 : 900;
  viewport(width, height, width <= 900);
  goto("/design-preview");
  // `goto` reloads the document and resets the emulated viewport, so re-apply it
  // and wait for innerWidth BEFORE settling: reference prices must be observed at
  // the final width, not the default one (B2 determinism).
  viewport(width, height, width <= 900);
  // Mobile device-metric emulation can round by a couple of pixels; accept a
  // small tolerance and record the actual innerWidth in the evidence.
  if (!(await settle(`Math.abs(window.innerWidth - ${width}) <= 2`))) throw new Error(`${label}@${width}: viewport did not apply (${evaluate("window.innerWidth")})`);
  await settleHome();
  await new Promise((resolve) => setTimeout(resolve, 300));
  // Confirm the final width again in case a resize event re-emitted.
  if (!(await settle(`Math.abs(window.innerWidth - ${width}) <= 2`))) throw new Error(`${label}@${width}: viewport drifted`);
  // A 15s reference-price refetch can briefly drop a compatible quote. Re-check
  // readiness and re-measure until the rendered state matches the fixture mode,
  // so the committed JSON always matches the pixels.
  let state = null;
  for (let attempt = 0; attempt < 8; attempt++) {
    state = measure();
    if (!state) throw new Error(`${label}@${width}: no Home`);
    const stateOk =
      (expected.invested === "zero" ? state.investedValue === "$0.00"
        : expected.invested === "value" ? (state.investedValue ?? "").startsWith("$")
        : !!state.investedUnavailable) &&
      state.hasAllocation === expected.allocation &&
      state.marketRows === expected.marketRows;
    if (stateOk) break;
    await settleHome();
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  if (!state) throw new Error(`${label}@${width}: no Home`);
  if (state.visibleHomes !== 1) throw new Error(`${label}@${width}: expected one visible Home, got ${state.visibleHomes}`);
  if (state.heading !== "Home") throw new Error(`${label}@${width}: heading ${state.heading}`);
  if (state.docOverflow) throw new Error(`${label}@${width}: document overflow`);
  // Financial values must never escape their panel, and must not ellipsize at
  // these approved sizes (B1). A crop/clip would hide a value silently.
  if (!state.rowContained) throw new Error(`${label}@${width}: row amount escapes its panel`);
  if (state.valueOverflow) throw new Error(`${label}@${width}: financial value clipped`);
  // Mode invariants: the rendered state must match this fixture's expectation.
  if (expected.invested === "zero" && state.investedValue !== "$0.00") throw new Error(`${label}@${width}: expected $0.00`);
  if (expected.invested === "value" && !(state.investedValue ?? "").startsWith("$")) throw new Error(`${label}@${width}: expected a USD total`);
  if (expected.invested === "unavailable" && !state.investedUnavailable) throw new Error(`${label}@${width}: expected unavailable total`);
  if (state.hasAllocation !== expected.allocation) throw new Error(`${label}@${width}: allocation ${state.hasAllocation}`);
  if (state.marketRows !== expected.marketRows) throw new Error(`${label}@${width}: market rows ${state.marketRows}`);
  // Two columns only when the content is wide enough for both panels.
  const stacked = width <= 768;
  if (stacked && state.gridColumns !== 1) throw new Error(`${label}@${width}: expected one column, got ${state.gridColumns}`);
  if (!stacked && state.gridColumns !== 2) throw new Error(`${label}@${width}: expected two columns, got ${state.gridColumns}`);
  if (!stacked && state.mainTop !== state.asideTop) throw new Error(`${label}@${width}: columns not top aligned`);
  if (!stacked && (state.mainWidth / (state.mainWidth + state.asideWidth)) < 0.62) throw new Error(`${label}@${width}: main column too narrow`);
  // Natural heights: columns start-aligned so a shorter column/panel is never
  // stretched to match its neighbour.
  if (state.gridAlign !== "start") throw new Error(`${label}@${width}: grid align ${state.gridAlign}`);
  if (!stacked && Math.abs(state.mainTop - state.asideTop) > 1) throw new Error(`${label}@${width}: columns not top aligned`);
  if (state.panels.some((panel) => !Number.isFinite(panel.height) || panel.height <= 0)) throw new Error(`${label}@${width}: degenerate panel height`);
  if (width <= 900) {
    // The background tab can apply scrolling a frame late; measure after two
    // requestAnimationFrame does not fire in a background tab, so scroll first
    // and measure synchronously after a short Node-side pause.
    let clearance = null;
    for (let attempt = 0; attempt < 20; attempt++) {
      act("window.scrollTo(0, document.documentElement.scrollHeight)");
      await new Promise((resolve) => setTimeout(resolve, 200));
      const measured = evaluate(`(() => { const home = ${HOME}; const shell = home && home.closest('.shell'); const nav = shell && [...shell.querySelectorAll('.shell-mobile-nav')].find((n) => !n.closest('[hidden]')); const navRect = nav && nav.getBoundingClientRect(); const last = home?.querySelector('.home-market')?.getBoundingClientRect(); return navRect && last && last.height > 0 && navRect.height > 0 ? { marketBottom: Math.round(last.bottom), navTop: Math.round(navRect.top) } : null; })()`);
      if (measured) { clearance = measured; break; }
    }
    if (!clearance) throw new Error(`${label}@${width}: clearance could not be measured`);
    if (clearance.marketBottom > clearance.navTop) throw new Error(`${label}@${width}: market obscured by mobile nav`);
    results.push({ label: `${prefix}-${width}-clearance`, ...clearance });
    evaluate("window.scrollTo(0, 0)");
  }
  shot(`${prefix}-${width}`);
  results.push({ label: `${prefix}-${width}`, width, height, ...state });
}

// Expanded/collapsed sidebar integration at 1440: reflow without a remount.
goto("/design-preview");
await settleHome();
viewport(1440, 900);
await settle("window.innerWidth === 1440");
await new Promise((resolve) => setTimeout(resolve, 300));
const railWidth = () => evaluate(`Math.round(${HOME}.closest('.shell').querySelector('.shell-sidebar').getBoundingClientRect().width)`);
if (railWidth() !== 224) {
  act(`${HOME}.closest('.shell').querySelector('.shell-sidebar__toggle').click()`);
  await settle(`Math.round(${HOME}.closest('.shell').querySelector('.shell-sidebar').getBoundingClientRect().width) === 224`);
}
await new Promise((resolve) => setTimeout(resolve, 350));
const expanded = measure();
shot(`${prefix}-sidebar-expanded-1440`);
act(`${HOME}.closest('.shell').querySelector('.shell-sidebar__toggle').click()`);
await settle(`Math.round(${HOME}.closest('.shell').querySelector('.shell-sidebar').getBoundingClientRect().width) === 64`);
await new Promise((resolve) => setTimeout(resolve, 350));
const collapsed = measure();
shot(`${prefix}-sidebar-collapsed-1440`);
// Expanding/collapsing must reflow without remounting Home state or losing values.
if (expanded.investedValue !== collapsed.investedValue) throw new Error(`${label}: invested value changed with the sidebar`);
if (expanded.positionRows !== collapsed.positionRows) throw new Error(`${label}: positions changed with the sidebar`);
results.push({ label: `${prefix}-sidebar-expanded-1440`, gridColumns: expanded.gridColumns, invested: expanded.investedValue, size: expanded.investedValueSize, marketRows: expanded.marketRows });
results.push({ label: `${prefix}-sidebar-collapsed-1440`, gridColumns: collapsed.gridColumns, invested: collapsed.investedValue, size: collapsed.investedValueSize, marketRows: collapsed.marketRows });

writeFileSync(`${dir}/checks-${label}.json`, JSON.stringify(results, null, 2) + "\n");
console.log(JSON.stringify(results, null, 2));
