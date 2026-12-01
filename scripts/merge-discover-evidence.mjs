// Assembles per-mode Discover checks into the committed discover-checks.json and
// re-validates the key invariants. Usage: node scripts/merge-discover-evidence.mjs
import { readFileSync, writeFileSync } from "node:fs";

const dir = "docs/evidence/discover-redesign";
const modes = ["default", "catalog-empty", "unavailable"];
const merged = {
  capturedAt: new Date().toISOString(),
  environment:
    "Synthetic offline fixtures via scripts/capture-all-discover-evidence.sh (isolated server on port 3199); no live credentials or services",
  modes: {},
};
let total = 0;
let problems = 0;

function check(condition, label) {
  if (!condition) {
    console.log("PROBLEM", label);
    problems++;
  }
}

for (const mode of modes) {
  const data = JSON.parse(readFileSync(`${dir}/checks-${mode}.json`, "utf8"));
  merged.modes[mode] = data;
  total += data.length;
  for (const record of data) {
    if (record.label.includes("disclosure") && record.open === true) {
      check(record.hasSource && record.hasCatalogCheck && record.hasPriceNote && record.hasMarketNote, `${record.label}: content`);
      continue;
    }
    if (record.label.includes("clearance")) {
      check(Number.isFinite(record.contentBottom) && Number.isFinite(record.navTop), record.label);
      continue;
    }
    if (record.label.includes("keyboard")) {
      check(record.linkFocusable === true && record.linkFocused === true, `${record.label}: link focus`);
      check(record.sortIsButton === true && Boolean(record.sortLabel), `${record.label}: sort button`);
      check(record.linkFocusRule === true && record.sortFocusRule === true, `${record.label}: focus rules`);
      check(record.selectFocusRule === true, `${record.label}: select focus rule`);
      check(record.mobileSelectLabelled === true, `${record.label}: select label`);
      continue;
    }
    check(record.visiblePanels === 1, `${record.label}: visible panels`);
    check(record.heading === "Discover", `${record.label}: heading`);
    check(record.docOverflow === false, `${record.label}: document overflow`);
    check(record.mobilePriceClipped === false, `${record.label}: clipped mobile price`);
    check(record.panelRadius === "12px", `${record.label}: panel radius`);
    check(record.panelBackground === "rgb(250, 250, 250)", `${record.label}: panel background`);
    check(record.panelPadding === "16px", `${record.label}: panel padding`);
    check(record.refreshWidth === 40 && record.refreshHeight === 40, `${record.label}: refresh size`);
    check(record.refreshLabel === "Refresh market data", `${record.label}: refresh label`);
    check(record.searchPlaceholder === "Search assets", `${record.label}: search placeholder`);
    check(record.disclosureOpen === false, `${record.label}: disclosure`);
    check(record.disclosureSummary === "Market data information", `${record.label}: disclosure label`);
    if (record.desktopVisible) {
      check(record.tableColumns === 4, `${record.label}: columns`);
      check(record.priceHeaderInteractive === false, `${record.label}: price header`);
      check(record.sortableHeaders === 3, `${record.label}: sortable headers`);
      check(record.sortArrows === 1, `${record.label}: sort arrows`);
      check(record.priceAlign === "right", `${record.label}: price alignment`);
      check(record.ariaSort.filter(Boolean).length === 3, `${record.label}: aria-sort`);
    }
    if (record.desktopVisible || record.mobileVisible) {
      if (record.controlsVisible === false) {
        check(/^\d+ assets?$/u.test(record.paginationText ?? ""), `${record.label}: single-page count`);
        check(record.prevDisabled === null && record.nextDisabled === null, `${record.label}: single-page controls`);
      } else {
        check(record.controlsVisible === true, `${record.label}: controls visible`);
        check(typeof record.prevDisabled === "boolean" && typeof record.nextDisabled === "boolean", `${record.label}: pager states`);
      }
    }
    if (record.mobileVisible) {
      check(record.metaAligned === true, `${record.label}: meta alignment`);
      check(record.mobileMetaCount + record.mobileMissingMetaCount === record.rowCount, `${record.label}: metadata count`);
      if (record.metaRowHeight !== null && record.metaFreeRowHeight !== null) {
        check(record.metaFreeRowHeight < record.metaRowHeight, `${record.label}: metadata space`);
      }
      check(record.sortHeight === 36, `${record.label}: sort height`);
      check(/^9999px/u.test(record.sortRadius ?? ""), `${record.label}: sort radius`);
      check(record.sortBackground === "rgb(230, 231, 235)", `${record.label}: sort background`);
      check(record.sortFontSize === "13px" && record.sortFontWeight === "500", `${record.label}: sort typography`);
      check(record.sortBorderTopWidth === "0px" && record.sortBorderBottomWidth === "1px", `${record.label}: sort boundary`);
      check(record.sortAppearance !== "none", `${record.label}: native select appearance`);
    }
    if (record.stateTitle) {
      check(record.desktopVisible === false && record.mobileVisible === false, `${record.label}: table in state mode`);
      check(!record.paginationText, `${record.label}: result count in state mode`);
    }
  }
}

merged.totalChecks = total;
writeFileSync(`${dir}/discover-checks.json`, JSON.stringify(merged, null, 2) + "\n");
console.log("total", total, "problems", problems);
process.exit(problems ? 1 : 0);
