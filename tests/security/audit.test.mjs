import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { AUTHORIZED_EXCEPTION_CONTEXTS, checkAudit } from "../../scripts/security/audit.mjs";

const policy = JSON.parse(readFileSync(new URL("../../docs/security/privy-zod-exception.json", import.meta.url)));
const lock = JSON.parse(readFileSync(new URL("../../package-lock.json", import.meta.url)));
const now = Date.parse("2026-11-24T00:00:00Z");
const options = { development: true, now };
function fixture() {
  return {
    auditReportVersion: 2,
    metadata: { vulnerabilities: { high: 12, critical: 0 } },
    vulnerabilities: Object.fromEntries(Object.entries(policy.findings).map(([name, value]) =>
      [name, { severity: value.severity, via: structuredClone(value.via), nodes: Object.keys(value.nodes) }])),
  };
}

test("authorized exception contexts are explicitly limited to development and dev3", () => {
  assert.deepEqual([...AUTHORIZED_EXCEPTION_CONTEXTS], ["development", "dev3"]);
});

test("approved graph passes only in explicitly authorized, unexpired contexts", () => {
  for (const context of ["development", "dev3"]) {
    const result = checkAudit(fixture(), lock, policy, { context, now });
    assert.equal(result.accepted.length, 12);
    assert.equal(result.rejected.length, 0);
    assert.equal(result.active, true);
  }
  assert.equal(checkAudit(fixture(), lock, policy, options).accepted.length, 12);

  for (const context of [
    {},
    { development: false, now },
    { context: "strict", now },
    { context: "staging", now },
    { context: "main", now },
    { context: "production", now },
    { context: "workflow_dispatch", now },
    { context: "development", now: Date.parse(policy.expiresAt) },
    { context: "dev3", now: Date.parse(policy.expiresAt) },
  ]) {
    const result = checkAudit(fixture(), lock, policy, context);
    assert.equal(result.accepted.length, 0);
    assert.equal(result.rejected.length, 12);
  }
});

test("unrelated advisory on an approved package is rejected", () => {
  const report = fixture();
  report.vulnerabilities.zod.via.push({ url: "https://example.invalid/new-advisory", severity: "high" });
  assert.deepEqual(checkAudit(report, lock, policy, options).rejected, ["zod"]);
});

test("new package, severity escalation, dependency path and version changes fail in authorized contexts", () => {
  for (const context of ["development", "dev3"]) {
    for (const mutate of [
      (r) => { r.vulnerabilities.zod.severity = "critical"; r.metadata.vulnerabilities = { high: 11, critical: 1 }; },
      (r) => { r.vulnerabilities.zod.nodes.push("node_modules/unapproved/node_modules/zod"); },
      (r, l) => { l.packages[r.vulnerabilities.zod.nodes[0]].version = "3.0.0"; },
      (r) => { r.vulnerabilities.unrelated = { severity: "high", via: ["zod"], nodes: ["node_modules/unrelated"] }; r.metadata.vulnerabilities.high++; },
    ]) {
      const report = fixture();
      const changedLock = structuredClone(lock);
      mutate(report, changedLock);
      assert.ok(checkAudit(report, changedLock, policy, { context, now }).rejected.length > 0);
    }
  }
});

test("invalid audit context fails closed", () => {
  for (const context of ["", 42, null, false, {}]) {
    assert.throws(() => checkAudit(fixture(), lock, policy, { context, now }));
  }
});

test("audit errors, unknown schemas, missing data and inconsistent counts fail closed", () => {
  for (const report of [{}, { ...fixture(), error: { code: "ENETWORK" } },
    { ...fixture(), auditReportVersion: 3 }, { ...fixture(), vulnerabilities: {} }]) {
    assert.throws(() => checkAudit(report, lock, policy, options));
  }
});

test("fixed findings disappear without requiring vulnerable dependencies to remain", () => {
  const report = fixture();
  delete report.vulnerabilities.zod;
  report.metadata.vulnerabilities.high--;
  assert.equal(checkAudit(report, lock, policy, options).accepted.length, 11);
  assert.equal(checkAudit({ auditReportVersion: 2, vulnerabilities: {}, metadata: { vulnerabilities: { high: 0, critical: 0 } } }, lock, policy).rejected.length, 0);
});
