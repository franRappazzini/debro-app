import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const readText = (name) => readFileSync(join(root, name), "utf8");

const GOVERNANCE_PATHS = [
  ".github/workflows/*",
  "AGENTS.md",
  "docs/GITHUB_WORKFLOW.md",
  "docs/security/*",
  "scripts/security/*",
  "tests/security/*",
  "vercel.json",
];

test("Vercel deploys only the four approved branches", () => {
  const { git } = JSON.parse(readText("vercel.json"));
  assert.deepEqual(git?.deploymentEnabled, {
    "*": false,
    main: true,
    staging: true,
    development: true,
    dev3: true,
  });
});

test("vercel.json is excluded from auto-merge by both merge jobs", () => {
  const lines = readText(".github/workflows/ci.yml").split("\n");
  const gates = [];
  lines.forEach((line, index) => {
    if (line.includes(".github/workflows/*|AGENTS.md|")) {
      gates.push({ line, index });
    }
  });
  assert.equal(gates.length, 2, "both merge jobs must keep a governance-sensitive file gate");
  for (const { line, index } of gates) {
    const patterns = line.trim().replace(/\)$/, "").split("|");
    for (const path of GOVERNANCE_PATHS) {
      assert.ok(patterns.includes(path), `governance gate is missing ${path}`);
    }
    const action = lines.slice(index + 1, index + 4).join("\n");
    assert.match(action, /Manual merge required for governance-sensitive file/);
    assert.match(action, /\bexit 0\b/);
  }
});
