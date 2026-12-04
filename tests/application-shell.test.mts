import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  activeNavigation,
  breakpointForWidth,
  defaultCollapsed,
  localizeNavigation,
  retainedOverride,
  shellNavigation,
  sidebarAttribute,
} from "../components/shell/navigation.mts";

test("one navigation config drives both surfaces and preserves existing destinations", () => {
  assert.deepEqual(shellNavigation.map((item) => item.id), ["home", "discover", "portfolio", "watchlist"]);
  assert.deepEqual(shellNavigation.map((item) => item.href), [
    "/",
    "/discover",
    "/portfolio",
    null,
  ]);
  // Watchlist remains explicitly unavailable; no new route is invented.
  assert.equal(shellNavigation.find((item) => item.id === "watchlist")?.href, null);
  for (const item of shellNavigation) assert.ok(item.icon.length > 0 && item.label.startsWith("broker.nav."));
});

test("active route indication is exact-path and never marks an asset detail", () => {
  assert.equal(activeNavigation("/"), "home");
  assert.equal(activeNavigation("/discover"), "discover");
  assert.equal(activeNavigation("/portfolio"), "portfolio");
  assert.equal(activeNavigation("/assets/apple"), null);
  assert.equal(activeNavigation("/discover/extra"), null);
  assert.equal(activeNavigation("/login"), null);
  assert.equal(activeNavigation("/"), "home");
});

test("shell breakpoints match the approved responsive contract", () => {
  assert.equal(breakpointForWidth(320), "mobile");
  assert.equal(breakpointForWidth(900), "mobile");
  assert.equal(breakpointForWidth(901), "compact");
  assert.equal(breakpointForWidth(1024), "compact");
  assert.equal(breakpointForWidth(1279), "compact");
  assert.equal(breakpointForWidth(1280), "expanded");
  assert.equal(breakpointForWidth(1920), "expanded");
});

test("sidebar defaults: expanded at 1280+, compact below, mobile hidden", () => {
  assert.equal(defaultCollapsed("expanded"), false);
  assert.equal(defaultCollapsed("compact"), true);
  assert.equal(defaultCollapsed("mobile"), true);
});

test("manual sidebar override is emitted only when explicitly chosen", () => {
  assert.equal(sidebarAttribute(null), undefined);
  assert.equal(sidebarAttribute(false), "expanded");
  assert.equal(sidebarAttribute(true), "collapsed");
});

test("an explicit override is dropped when the viewport crosses a breakpoint", () => {
  // Chosen at expanded desktop, kept while the breakpoint is unchanged.
  const collapsedAtExpanded = { value: true, at: "expanded" as const };
  assert.deepEqual(retainedOverride(collapsedAtExpanded, "expanded"), collapsedAtExpanded);
  // Crossing to compact discards it, so returning to expanded re-defaults open.
  assert.equal(retainedOverride(collapsedAtExpanded, "compact"), null);
  assert.equal(retainedOverride(collapsedAtExpanded, "mobile"), null);
  // Cross back: nothing stale is resurrected; a fresh state starts from default.
  assert.equal(retainedOverride(null, "expanded"), null);
  assert.equal(retainedOverride(null, "compact"), null);
  // An override made at compact survives only within compact.
  const expandedAtCompact = { value: false, at: "compact" as const };
  assert.deepEqual(retainedOverride(expandedAtCompact, "compact"), expandedAtCompact);
  assert.equal(retainedOverride(expandedAtCompact, "expanded"), null);
});

test("localized entries resolve labels through the consumer translator", () => {
  const translated = localizeNavigation((key) => `t:${key}`);
  assert.deepEqual(translated.map((entry) => entry.label), [
    "t:broker.nav.home",
    "t:broker.nav.discover",
    "t:broker.nav.portfolio",
    "t:broker.nav.watchlist",
  ]);
  assert.equal(translated[3].href, null);
});

test("broker routes share one authenticated shell and session boundary", () => {
  const layout = readFileSync(new URL("../app/(application)/(broker)/layout.tsx", import.meta.url), "utf8");
  assert.match(layout, /<BrokerSession key=\{cacheScope\} cacheScope=\{cacheScope\} userId=/u);
  assert.match(layout, /<BrokerShell/u);
  assert.match(layout, /const cacheScope = sessionCacheScope\(identity\)/u);
  assert.doesNotMatch(layout, /redirect\(/u);
});
