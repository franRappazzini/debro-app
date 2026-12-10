import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  activeNavigation,
  breakpointForWidth,
  defaultCollapsed,
  formatSidebarPreference,
  localizeNavigation,
  mobileNavigation,
  parseSidebarPreference,
  readSidebarPreference,
  restoredOverride,
  retainedOverride,
  shellNavigation,
  sidebarAttribute,
  sidebarPreferenceKey,
  writeSidebarPreference,
  type SidebarPreferenceStorage,
} from "../components/shell/navigation.mts";

test("one navigation config drives both surfaces and preserves existing destinations", () => {
  assert.deepEqual(shellNavigation.map((item) => item.id), ["home", "discover", "portfolio", "watchlist", "futures"]);
  assert.deepEqual(shellNavigation.map((item) => item.href), [
    "/",
    "/discover",
    "/portfolio",
    null,
    null,
  ]);
  // Watchlist and Futures remain explicitly unavailable; no new route is invented.
  assert.equal(shellNavigation.find((item) => item.id === "watchlist")?.href, null);
  assert.equal(shellNavigation.find((item) => item.id === "futures")?.href, null);
  for (const item of shellNavigation) assert.ok(item.icon.length > 0 && item.label.startsWith("broker.nav."));
});

test("Futures is a desktop-only coming-soon placeholder after Watchlist", () => {
  const ids = shellNavigation.map((item) => item.id);
  assert.equal(ids.indexOf("futures"), ids.indexOf("watchlist") + 1);
  const futures = shellNavigation.find((item) => item.id === "futures");
  assert.equal(futures?.status, "coming-soon");
  assert.equal(futures?.desktopOnly, true);
  // No route exists, so it can never become the active destination.
  assert.equal(activeNavigation("/futures"), null);
  // The mobile bottom bar keeps exactly its existing four destinations.
  const localized = localizeNavigation((key) => key);
  assert.deepEqual(mobileNavigation(localized).map((entry) => entry.id), [
    "home",
    "discover",
    "portfolio",
    "watchlist",
  ]);
});

test("active route indication is exact-path and never marks an asset detail", () => {
  assert.equal(activeNavigation("/"), "home");
  assert.equal(activeNavigation("/discover"), "discover");
  assert.equal(activeNavigation("/portfolio"), "portfolio");
  assert.equal(activeNavigation("/futures"), null);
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
    "t:broker.nav.futures",
  ]);
  assert.equal(translated[3].href, null);
  assert.equal(translated[3].status, "t:broker.comingSoon");
  assert.equal(translated[4].href, null);
  assert.equal(translated[4].status, "t:broker.comingSoon");
  // Only the sidebar receives the Futures placeholder.
  assert.equal(mobileNavigation(translated).length, 4);
});

function memoryStorage(): SidebarPreferenceStorage & { values: Map<string, string> } {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, value),
  };
}

test("the rail choice round-trips through browser storage in both directions", () => {
  const storage = memoryStorage();
  // First visit: nothing stored yet, so the responsive default applies.
  assert.equal(readSidebarPreference(storage), null);
  writeSidebarPreference(storage, true);
  assert.equal(storage.values.get(sidebarPreferenceKey), "collapsed");
  assert.equal(readSidebarPreference(storage), true);
  writeSidebarPreference(storage, false);
  assert.equal(storage.values.get(sidebarPreferenceKey), "expanded");
  assert.equal(readSidebarPreference(storage), false);
  // Only the rail state is ever written under the shell key.
  assert.deepEqual([...storage.values.values()], ["expanded"]);
  assert.match(sidebarPreferenceKey, /^debro:shell:/u);
  assert.equal(formatSidebarPreference(true), "collapsed");
  assert.equal(formatSidebarPreference(false), "expanded");
});

test("invalid or unavailable storage falls back to the responsive default", () => {
  assert.equal(parseSidebarPreference(null), null);
  assert.equal(parseSidebarPreference(""), null);
  assert.equal(parseSidebarPreference("true"), null);
  assert.equal(parseSidebarPreference("open"), null);
  assert.equal(parseSidebarPreference("collapsed"), true);
  assert.equal(parseSidebarPreference("expanded"), false);

  const blocked: SidebarPreferenceStorage = {
    getItem: () => {
      throw new Error("storage blocked");
    },
    setItem: () => {
      throw new Error("storage blocked");
    },
  };
  assert.equal(readSidebarPreference(blocked), null);
  assert.doesNotThrow(() => writeSidebarPreference(blocked, true));

  // Missing storage (SSR or a browser that disables it) is equally harmless.
  assert.equal(readSidebarPreference(null), null);
  assert.equal(readSidebarPreference(undefined), null);
  assert.doesNotThrow(() => writeSidebarPreference(null, false));
  assert.doesNotThrow(() => writeSidebarPreference(undefined, false));
});

test("a stored rail choice is restored only on the desktop/tablet shell", () => {
  assert.equal(restoredOverride(null, "expanded"), null);
  assert.deepEqual(restoredOverride(true, "expanded"), { value: true, at: "expanded" });
  assert.deepEqual(restoredOverride(false, "expanded"), { value: false, at: "expanded" });
  assert.deepEqual(restoredOverride(false, "compact"), { value: false, at: "compact" });
  // The mobile shell has no rail: a desktop choice never forces its layout.
  assert.equal(restoredOverride(true, "mobile"), null);
  assert.equal(restoredOverride(false, "mobile"), null);
});

test("reload restores both directions while the breakpoint contract is unchanged", () => {
  // Same resolution the shell performs: adopt once, then retain only at the
  // breakpoint the choice belongs to, otherwise use the responsive default.
  const resolve = (stored: boolean | null, width: number) => {
    const breakpoint = breakpointForWidth(width);
    const restored = restoredOverride(stored, breakpoint);
    const manual = retainedOverride(restored, breakpoint)?.value ?? null;
    return manual ?? defaultCollapsed(breakpoint);
  };

  // First visit at every breakpoint keeps today's defaults.
  assert.equal(resolve(null, 1440), false);
  assert.equal(resolve(null, 1024), true);
  assert.equal(resolve(null, 390), true);

  // Both choices survive a hard refresh at the width they were made at.
  assert.equal(resolve(true, 1440), true);
  assert.equal(resolve(false, 1024), false);

  // Desktop -> mobile -> desktop: mobile ignores the desktop rail preference
  // and returning to desktop keeps the documented breakpoint-default reset.
  const restoredAtExpanded = restoredOverride(true, "expanded");
  assert.equal(retainedOverride(restoredAtExpanded, "mobile"), null);
  assert.equal(retainedOverride(restoredAtExpanded, "compact"), null);
  assert.equal(resolve(true, 390), true);
});

test("broker routes share one authenticated shell and session boundary", () => {
  const layout = readFileSync(new URL("../app/(application)/(broker)/layout.tsx", import.meta.url), "utf8");
  assert.match(layout, /<BrokerSession key=\{cacheScope\} cacheScope=\{cacheScope\} userId=/u);
  assert.match(layout, /<BrokerShell/u);
  assert.match(layout, /const cacheScope = sessionCacheScope\(identity\)/u);
  assert.doesNotMatch(layout, /redirect\(/u);
});
