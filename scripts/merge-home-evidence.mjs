// Assembles the per-mode checks-<mode>.json files into the committed
// home-checks.json and verifies each record matches its fixture expectation.
// Usage: node scripts/merge-home-evidence.mjs
import { readFileSync, writeFileSync } from "node:fs";

const dir = "docs/evidence/home-redesign";
const modes = ["default", "populated", "partial", "unavailable", "catalog-error"];
const expectations = {
  default: { invested: "zero", allocation: false, marketRows: 1 },
  populated: { invested: "value", allocation: true, marketRows: 4 },
  partial: { invested: "unavailable", allocation: false, marketRows: 4 },
  unavailable: { invested: "unavailable", allocation: false, marketRows: 4 },
  "catalog-error": { invested: "unavailable", allocation: false, marketRows: 0 },
};

const merged = {
  capturedAt: new Date().toISOString(),
  environment: "Synthetic offline fixtures via scripts/capture-all-home-evidence.sh (isolated server on port 3199); no live credentials or services",
  modes: {},
};
let total = 0;
let problems = 0;
for (const mode of modes) {
  const data = JSON.parse(readFileSync(`${dir}/checks-${mode}.json`, "utf8"));
  merged.modes[mode] = data;
  total += data.length;
  const expected = expectations[mode];
  for (const record of data) {
    if (record.label.includes("clearance")) {
      if (!Number.isFinite(record.marketBottom) || !Number.isFinite(record.navTop)) { console.log("MISSING CLEARANCE", record.label); problems++; }
      continue;
    }
    if (record.rowContained !== true || record.valueOverflow !== false) { console.log("CONTAINMENT", record.label); problems++; }
    if (record.unavailableDashOk === false || record.pricedValuesOk === false) { console.log("VALUE-RENDER", record.label); problems++; }
    const zero = record.investedValue === "$0.00";
    const value = (record.investedValue || "").startsWith("$");
    if (expected.invested === "zero" && !zero) { console.log("INVESTED", record.label, JSON.stringify(record.investedValue)); problems++; }
    if (expected.invested === "value" && !value) { console.log("INVESTED", record.label, JSON.stringify(record.investedValue)); problems++; }
    if (expected.invested === "unavailable" && !record.investedUnavailable) { console.log("INVESTED", record.label); problems++; }
    if (record.hasAllocation !== expected.allocation) { console.log("ALLOC", record.label); problems++; }
    if (record.marketRows !== expected.marketRows) { console.log("ROWS", record.label, record.marketRows); problems++; }
  }
}
merged.totalChecks = total;
writeFileSync(`${dir}/home-checks.json`, JSON.stringify(merged, null, 2) + "\n");
console.log("total", total, "problems", problems);
process.exit(problems ? 1 : 0);
