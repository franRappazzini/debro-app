import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";

const usage = "Usage: node scripts/check-development-mainnet-offline.mjs --backend-only | --browser /absolute/playwright/index.mjs /absolute/chrome";
const [mode, ...args] = process.argv.slice(2);
const browser = mode === "--browser" && args.length === 2 && args.every(path => isAbsolute(path) && existsSync(path));
if (!browser && !(mode === "--backend-only" && !args.length)) {
  console.error(usage);
  process.exit(2);
}

const cwd = fileURLToPath(new URL("../", import.meta.url));
// Child processes get neither provider bindings nor overrides for the local fixture vendors.
const env = { PATH: process.env.PATH ?? "", LC_ALL: "C", NEXT_TELEMETRY_DISABLED: "1" };
const steps = [
  ["Offline repository tests", process.execPath, "--test"],
  ["Development transaction journal", "bash", "scripts/check-transaction-postgres.sh", "tests/development-transaction-postgres.test.mts"],
  ["Development Jupiter quota", "bash", "scripts/check-transaction-postgres.sh", "tests/development-jupiter-admission.test.mts"],
];

if (browser) {
  steps.push(
    ["Development wallet-read browser fixture", process.execPath, "scripts/check-jupiter-market-browser.mjs", ...args, "--development-reads"],
    ["Portfolio and investment browser fixture", process.execPath, "scripts/check-jupiter-market-browser.mjs", ...args, "--portfolio-trade"],
  );
}

const failed = [];
for (const [name, command, ...commandArgs] of steps) {
  console.log(`\n${name}`);
  const result = spawnSync(command, commandArgs, { cwd, env, stdio: "inherit" });
  if (result.status !== 0) failed.push(name);
}

if (failed.length) {
  console.error(`Offline verification failed in ${failed.join(", ")}.`);
  process.exitCode = 1;
} else {
  console.log("\nRequested offline suite passed.");
}
if (!browser) console.log("Browser fixtures were not requested.");
console.log("Hosted acceptance remains pending.");
