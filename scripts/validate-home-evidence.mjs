// Verifies the committed home-checks.json agrees with each fixture mode and
// that every record carries containment and numeric clearance values.
// Usage: node scripts/validate-home-evidence.mjs
import { readFileSync } from "node:fs";

const merged = JSON.parse(readFileSync("docs/evidence/home-redesign/home-checks.json", "utf8"));
const expectations = {
  default: { invested: "zero", allocation: false, marketRows: 1 },
  populated: { invested: "value", allocation: true, marketRows: 4 },
  partial: { invested: "unavailable", allocation: false, marketRows: 4 },
  unavailable: { invested: "unavailable", allocation: false, marketRows: 4 },
  "catalog-error": { invested: "unavailable", allocation: false, marketRows: 0 },
};
let problems = 0;
for (const [mode, data] of Object.entries(merged.modes)) {
  const expected = expectations[mode];
  for (const record of data) {
    if (record.label.includes("clearance")) {
      if (!Number.isFinite(record.marketBottom) || !Number.isFinite(record.navTop)) { console.log("MISSING CLEARANCE", record.label); problems++; }
      continue;
    }
    if (record.rowContained !== true || record.valueOverflow !== false) { console.log("CONTAINMENT", record.label); problems++; }
    if (!("unavailableDashOk" in record) || !("pricedValuesOk" in record) || !Number.isInteger(record.unavailableValues)) { console.log("VALUE-FIELDS", record.label); problems++; }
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
console.log("total", merged.totalChecks, "problems", problems);
process.exit(problems ? 1 : 0);
