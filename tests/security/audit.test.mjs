import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { auditContext, checkAudit } from "../../scripts/security/audit.mjs";

const policy = JSON.parse(readFileSync(new URL("../../docs/security/privy-zod-exception.json", import.meta.url)));
const lock = JSON.parse(readFileSync(new URL("../../package-lock.json", import.meta.url)));
const options = { development: true, now: Date.parse("2026-11-24T00:00:00Z") };
function fixture() {
  return {
    auditReportVersion: 2,
    metadata: { vulnerabilities: { high: 12, critical: 0 } },
    vulnerabilities: Object.fromEntries(Object.entries(policy.findings).map(([name, value]) =>
      [name, { severity: value.severity, via: structuredClone(value.via), nodes: Object.keys(value.nodes) }])),
  };
}

test("approved development graph passes while strict and expired contexts fail", () => {
  assert.equal(checkAudit(fixture(), lock, policy, options).accepted.length, 12);
  for (const context of [{}, { ...options, development: false }, { ...options, now: Date.parse(policy.expiresAt) }]) {
    assert.equal(checkAudit(fixture(), lock, policy, context).rejected.length, 12);
  }
});

test("unrelated advisory on an approved package is rejected", () => {
  const report = fixture();
  report.vulnerabilities.zod.via.push({ url: "https://example.invalid/new-advisory", severity: "high" });
  assert.deepEqual(checkAudit(report, lock, policy, options).rejected, ["zod"]);
});

test("new package, severity escalation, dependency path and version changes fail", () => {
  for (const mutate of [
    (r) => { r.vulnerabilities.zod.severity = "critical"; r.metadata.vulnerabilities = { high: 11, critical: 1 }; },
    (r) => { r.vulnerabilities.zod.nodes.push("node_modules/unapproved/node_modules/zod"); },
    (r, l) => { l.packages[r.vulnerabilities.zod.nodes[0]].version = "3.0.0"; },
    (r) => { r.vulnerabilities.unrelated = { severity: "high", via: ["zod"], nodes: ["node_modules/unrelated"] }; r.metadata.vulnerabilities.high++; },
  ]) {
    const report = fixture();
    const changedLock = structuredClone(lock);
    mutate(report, changedLock);
    assert.ok(checkAudit(report, changedLock, policy, options).rejected.length > 0);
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

test("canary audit exception requires the protected Owner Preview", () => {
  const env = { DEBRO_AUDIT_CONTEXT: "gecko-mainnet", DEBRO_ENVIRONMENT: "gecko-mainnet",
    VERCEL_GIT_COMMIT_REF: "gecko-mainnet", VERCEL_ENV: "preview",
    DEBRO_CANARY_AUDIT_ACCESS: "protected-owner-only", DEBRO_CANARY_READ_ONLY: "true" };
  assert.equal(checkAudit(fixture(), lock, policy, { ...auditContext(env, policy), now: options.now }).accepted.length, 12);
  for (const patch of [{ VERCEL_ENV: "production" }, { VERCEL_GIT_COMMIT_REF: "gecko" },
    { DEBRO_AUDIT_CONTEXT: "development" },
    { DEBRO_CANARY_AUDIT_ACCESS: "public" }]) {
    const context = auditContext({ ...env, ...patch }, policy);
    assert.equal(checkAudit(fixture(), lock, policy, { ...context, now: options.now }).rejected.length, 12);
  }
  const partial = fixture();
  partial.vulnerabilities.zod.nodes.pop();
  assert.deepEqual(checkAudit(partial, lock, policy, { ...auditContext(env, policy), now: options.now }).rejected, ["zod"]);
});
