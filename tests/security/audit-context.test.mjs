import assert from "node:assert/strict";
import test from "node:test";
import { resolveAuditContext } from "../../scripts/security/audit-context.mjs";

test("approved pull requests and pushes resolve to authorized contexts", () => {
  assert.equal(
    resolveAuditContext({ eventName: "pull_request", baseRef: "development", headRef: "feat/safe-change" }),
    "development",
  );
  assert.equal(
    resolveAuditContext({ eventName: "pull_request", baseRef: "development", headRef: "chore/dev3-docs" }),
    "strict",
  );
  assert.equal(
    resolveAuditContext({ eventName: "pull_request", baseRef: "development", headRef: "DEV3-related" }),
    "strict",
  );
  assert.equal(
    resolveAuditContext({ eventName: "push", ref: "refs/heads/development" }),
    "development",
  );
  assert.equal(
    resolveAuditContext({ eventName: "pull_request", baseRef: "dev3", headRef: "dev3-feature" }),
    "dev3",
  );
  assert.equal(
    resolveAuditContext({ eventName: "pull_request", baseRef: "dev3", headRef: "chore/dev3-privy-audit-exception" }),
    "dev3",
  );
  assert.equal(
    resolveAuditContext({ eventName: "push", ref: "refs/heads/dev3" }),
    "dev3",
  );
});

test("workflow_dispatch is strict even on development or dev3", () => {
  for (const ref of ["refs/heads/development", "refs/heads/dev3", "refs/heads/main", "refs/heads/staging"]) {
    assert.equal(resolveAuditContext({ eventName: "workflow_dispatch", ref }), "strict");
  }
});

test("staging, main, production and unauthorized contexts are strict", () => {
  const cases = [
    { eventName: "pull_request", baseRef: "staging", headRef: "feat/x" },
    { eventName: "pull_request", baseRef: "main", headRef: "release/x" },
    { eventName: "pull_request", baseRef: "production", headRef: "feat/x" },
    { eventName: "push", ref: "refs/heads/staging" },
    { eventName: "push", ref: "refs/heads/main" },
    { eventName: "push", ref: "refs/heads/production" },
    { eventName: "push", ref: "refs/tags/v1.0.0" },
    { eventName: "schedule", ref: "refs/heads/development" },
    { eventName: "repository_dispatch", ref: "refs/heads/dev3" },
    { eventName: "", ref: "" },
  ];
  for (const input of cases) {
    assert.equal(resolveAuditContext(input), "strict");
  }
});
