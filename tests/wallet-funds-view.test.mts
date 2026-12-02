import assert from "node:assert/strict";
import test from "node:test";
import { selectedAddress, formatAtoms, fundsFresh, depositAddress, copyAddress } from "../lib/portfolio/funds-view.mts";

test("single wallet auto-selects; multiple wallets need a valid explicit selection", () => {
  const a = { address: "a" }, b = { address: "b" };
  assert.equal(selectedAddress([], null), null);
  assert.equal(selectedAddress([a], null), "a");
  assert.equal(selectedAddress([a, b], null), null);
  assert.equal(selectedAddress([a, b], "b"), "b");
  assert.equal(selectedAddress([a, b], "removed"), null);
});
test("format exact SOL and USDC without floating point", () => {
  assert.equal(formatAtoms("0", 6), "0");
  assert.equal(formatAtoms("12345678", 6), "12.345678");
  assert.equal(formatAtoms("9007199254740993", 9), "9,007,199.254740993");
  assert.throws(() => formatAtoms("1e9", 6));
});
test("cash becomes stale after 60 seconds or a failed refresh", () => {
  assert.equal(fundsFresh(100, 60099, false), true);
  assert.equal(fundsFresh(100, 60100, false), false);
  assert.equal(fundsFresh(100, 200, true), false);
});

test("deposit destination requires fresh verified selection and copy reports feedback", async () => {
  const selected = { address: "associated-wallet" };
  assert.equal(depositAddress("fresh", selected, true), selected.address);
  for (const state of ["stale", "unavailable", "loading", "noWallet", "select"]) assert.equal(depositAddress(state, selected, true), null);
  assert.equal(depositAddress("fresh", selected, false), null);
  assert.equal(depositAddress("fresh", null, true), null);
  let value = "";
  assert.equal(await copyAddress({ writeText: async text => { value = text; } }, selected.address), "copied");
  assert.equal(value, selected.address);
  assert.equal(await copyAddress(undefined, selected.address), "error");
  assert.equal(await copyAddress({ writeText: async () => { throw Error("denied"); } }, selected.address), "error");
});
