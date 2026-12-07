import { strict as assert } from "node:assert";
import { test } from "node:test";
import { createCanaryOperationLimit } from "../lib/transactions/canary-operation-limit.mts";

test("polling cannot consume operation action capacity", () => {
  let now = 0;
  const allow = createCanaryOperationLimit(() => now);
  for (let i = 0; i < 120; i++) assert.equal(allow("owner", i % 2 ? "status" : "current"), true);
  assert.equal(allow("owner", "status"), false);
  for (const action of ["approve", "sign", "submit", "decline"]) assert.equal(allow("owner", action), true);
  assert.equal(allow("other-owner", "status"), true);
  now = 60_000;
  assert.equal(allow("owner", "status"), true);
});
