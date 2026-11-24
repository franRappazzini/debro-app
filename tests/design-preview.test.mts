import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { demoAssets, selectDemoAssets } from "../app/design-preview/demo-assets.mts";

test("demo search matches names and symbols without case or edge whitespace sensitivity", () => {
  assert.deepEqual(selectDemoAssets("  nStX  ", "all", "ascending").map((asset) => asset.id), ["northstar"]);
  assert.deepEqual(selectDemoAssets("Health", "all", "ascending").map((asset) => asset.id), ["oakline"]);
  assert.equal(selectDemoAssets("unknown fixture", "all", "ascending").length, 0);
});

test("sector filters compose with search and clear back to the complete fixture", () => {
  assert.equal(selectDemoAssets("", "technology", "ascending").length, 2);
  assert.equal(selectDemoAssets("NSTx", "healthcare", "ascending").length, 0);
  assert.equal(selectDemoAssets("", "all", "ascending").length, demoAssets.length);
});

test("name sorting reverses predictably without mutating demonstration fixtures", () => {
  const originalOrder = demoAssets.map((asset) => asset.id);
  const ascending = selectDemoAssets("", "all", "ascending").map((asset) => asset.id);
  assert.equal(ascending[0], "harbor");
  assert.equal(ascending.at(-1), "vertex");
  assert.deepEqual(selectDemoAssets("", "all", "descending").map((asset) => asset.id), ascending.toReversed());
  assert.deepEqual(demoAssets.map((asset) => asset.id), originalOrder);
});

test("the three approved original SVG sources remain byte-identical", () => {
  for (const [name, expected] of [
    ["debro-icon.svg", "2af9e893444443f24c15f6360b82d523889a5c660c6f7515abdca690e8aa16b1"],
    ["debro-logo.svg", "c2d5ee80bb4f19c6bfab4916b42988eb4edb9cfef72da0662403436df810d131"],
    ["debro-logo-vertical.svg", "6e9b30df1227e7e3b5b7fcd290317e3192704c7e945d07d4f7c4f5286de10545"],
  ]) {
    const source = readFileSync(new URL(`../public/brand/${name}`, import.meta.url));
    assert.equal(createHash("sha256").update(source).digest("hex"), expected);
  }
});
