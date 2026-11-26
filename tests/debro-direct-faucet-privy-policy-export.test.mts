import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  buildExpectedPrivyFaucetPolicy,
  verifyExpectedPrivyPolicy,
} from "../lib/debro-direct/faucet/privy-policy.mts";
import {
  FAUCET_DISTRIBUTOR_ADDRESS,
  LEGACY_DISTRIBUTOR_ADDRESS,
  OWNER_APPROVED_PRIVY_DISTRIBUTOR_ADDRESS,
} from "../lib/debro-direct/faucet/amounts.mts";

test("Owner-pinned distributor replaces legacy distributor without authorizing a payout", () => {
  const approved = "Cf5pS7DwXu3y5nzZP6LcmuVZA8uUd1Pvi61Fan9oMvwv";
  assert.equal(FAUCET_DISTRIBUTOR_ADDRESS, approved);
  assert.equal(OWNER_APPROVED_PRIVY_DISTRIBUTOR_ADDRESS, approved);
  assert.equal(LEGACY_DISTRIBUTOR_ADDRESS, "fauHuPyafGvU9ghA1Gj94GFGePQmkBERg4ri26TTwAN");
  assert.notEqual(FAUCET_DISTRIBUTOR_ADDRESS, LEGACY_DISTRIBUTOR_ADDRESS);
  const gates = readFileSync(new URL("../lib/debro-direct/faucet/gates.mts", import.meta.url), "utf8");
  assert.match(gates, /DEBRO_DIRECT_FAUCET_ENABLED !== "1"/u);
  assert.match(gates, /DEBRO_DIRECT_FAUCET_OWNER_APPROVED !== "owner-approved-h3d-devnet"/u);
});

test("read-only policy exporter is identical to the pinned design and Owned by Owner quorum", async () => {
  const exporter = new URL("../scripts/export-dev3-faucet-privy-policy.mjs", import.meta.url);
  const json = execFileSync(process.execPath, [exporter.pathname], {
    encoding: "utf8",
    timeout: 15_000,
  });
  const actual = JSON.parse(json);
  const expected = await buildExpectedPrivyFaucetPolicy();
  assert.deepEqual(actual, { ...expected, owner_id: "n606kib2fyf8wjjk17zkfq0s" });
  assert.equal(verifyExpectedPrivyPolicy(actual, actual.owner_id, expected), true);
  assert.equal(actual.chain_type, "solana");
  assert.equal(actual.rules.filter((rule: { method: string }) => rule.method === "signTransaction").length, 3);
  assert.equal(actual.rules.some((rule: { method: string }) => rule.method === "*"), false);
});
