import assert from "node:assert/strict";
import test from "node:test";
import { claimCompletion, completesActiveInvestment, completionKey } from "../lib/transactions/investment-completion.mts";

test("only independently finalized active or recovered investments qualify for confirmation", () => {
  for (const direction of ["buy", "sell"]) {
    const result = { status: "finalized", stage: "investment-finalized", settlement: { direction, input: "1", output: "2" } };
    assert.equal(completesActiveInvestment(result, true), true);
    assert.equal(completesActiveInvestment(result, false), false);
    assert.equal(completesActiveInvestment({ ...result, wasPending: true }, false), true);
    assert.equal(completesActiveInvestment({ ...result, status: "pending" }, true), false);
    assert.equal(completesActiveInvestment({ ...result, settlement: undefined }, true), false);
    assert.equal(completesActiveInvestment({ ...result, stage: "funding-finalized" }, true), false);
  }
});

test("duplicate responses and remounts cannot reopen the same confirmation; acknowledgements belong to the user and operation", () => {
  const store = new Map<string, string>();
  const storage = { getItem: (key: string) => store.get(key) ?? null };
  const key = completionKey("user-a", "operation-a");
  assert.equal(claimCompletion(key, storage), true);
  assert.equal(claimCompletion(key, storage), false);
  const persisted = completionKey("user-a", "dismissed-before-reload");
  store.set(persisted, "1");
  assert.equal(claimCompletion(persisted, storage), false);
  assert.equal(claimCompletion(completionKey("user-b", "dismissed-before-reload"), storage), true);
  assert.equal(claimCompletion(completionKey("user-a", "operation-b"), storage), true);
});
