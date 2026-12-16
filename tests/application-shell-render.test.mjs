import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import * as React from "react";
import { jsx, jsxs, Fragment } from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import * as shellNavigation from "../components/shell/navigation.mts";
import { getI18n } from "../lib/i18n/index.mts";

const { activeNavigation, localizeNavigation, mobileNavigation } = shellNavigation;

// Render the shared shell without the Next router runtime.
const modules = new Map();

function cx(...values) {
  return values.filter(Boolean).join(" ");
}

function load(name) {
  if (modules.has(name)) return modules.get(name);
  const source = ts.transpileModule(
    readFileSync(new URL(`../components/shell/${name}.tsx`, import.meta.url), "utf8"),
    {
      compilerOptions: {
        jsx: ts.JsxEmit.ReactJSX,
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        esModuleInterop: true,
      },
    },
  ).outputText;
  const compiled = { exports: {} };
  // Mark CJS output as an ES module so `import X from` resolves `exports.default`.
  Object.defineProperty(compiled.exports, "__esModule", { value: true });
  modules.set(name, compiled.exports);
  vm.runInNewContext(source, {
    exports: compiled.exports,
    module: compiled,
    require: (id) => {
      if (id === "react") return React;
      if (id === "react/jsx-runtime") return { jsx, jsxs, Fragment };
      if (id === "next/link") {
        const Link = ({ href, children, ...rest }) => jsx("a", { href, ...rest, children });
        return { __esModule: true, default: Link };
      }
      if (id === "next/navigation") return { usePathname: () => "/discover" };
      if (id === "./navigation.mts") return shellNavigation;
      if (id === "../ui/cx") return { __esModule: true, cx };
      if (id === "@/lib/i18n/index.mts") {
        if (name === "AppFooter") return { getI18n };
        return { __esModule: true, getI18n: () => ({ t: (key) => key }) };
      }
      if (id.startsWith("./")) return load(id.slice(2));
      throw new Error(`Unresolved module in shell test: ${id}`);
    },
    console,
  });
  modules.set(name, compiled.exports);
  return compiled.exports;
}

function render(name, props) {
  return renderToStaticMarkup(jsx(load(name).default, props));
}

const activeEntry = { id: "discover", href: "/discover", label: "Discover", icon: "discover" };
const inactiveEntry = { id: "home", href: "/", label: "Home", icon: "home" };
const unavailableEntry = { id: "watchlist", href: null, label: "Watchlist", icon: "watchlist", status: "Coming soon" };
const navigation = localizeNavigation(getI18n().t);
const futuresEntry = navigation.find(({ id }) => id === "futures");

test("ApplicationShell renders one localized footer after the page with verified external links", () => {
  const html = render("ApplicationShell", { children: jsx("main", { id: "main-content", children: "Broker page" }) });
  const footers = Array.from(html.matchAll(/<footer class="shell-footer">([\s\S]*?)<\/footer>/g));
  assert.equal(footers.length, 1);
  assert.ok(html.includes("</main><footer"));
  const [, footer] = footers[0];
  assert.ok(footer.includes(`© ${new Date().getUTCFullYear()} DeBro. All rights reserved.`));
  assert.match(footer, /<nav[^>]+aria-label="DeBro links"/);
  assert.deepEqual(
    Array.from(footer.matchAll(/<a href="([^"]+)" target="_blank" rel="noopener noreferrer"(?: aria-label="([^"]+)")?>([^<]*)/g),
      ([, href, label, text]) => [href, label ?? text]),
    [
      ["https://debro.finance", "Website"],
      ["https://debro.finance/learn", "Learn"],
      ["https://x.com/debrofinance", "DeBro on X"],
    ],
  );
  assert.equal((footer.match(/<a /g) ?? []).length, 3);
});

test("NavigationItem keeps a real link, aria-current and the brand indicator", () => {
  const active = render("NavigationItem", { entry: activeEntry, active: true });
  assert.match(active, /<a href="\/discover" class="shell-nav__item" aria-current="page" data-active="true" title="Discover">/);
  assert.match(active, /shell-nav__indicator/);
  assert.match(active, /shell-nav__label">Discover<\//);

  const inactive = render("NavigationItem", { entry: inactiveEntry, active: false });
  assert.doesNotMatch(inactive, /aria-current/);
  assert.doesNotMatch(inactive, /data-active/);
  // The indicator node is always present but only painted for the active route.
  assert.match(inactive, /shell-nav__indicator/);
  assert.match(inactive, /<a href="\/" class="shell-nav__item" title="Home">/);
});

test("NavigationItem keeps unavailable destinations non-navigating but focusable", () => {
  const html = render("NavigationItem", { entry: unavailableEntry, active: false });
  assert.match(html, /<button type="button" class="shell-nav__item" aria-disabled="true" aria-describedby="shell-nav-watchlist-tooltip">/);
  assert.doesNotMatch(html, /disabled=""/);
  assert.doesNotMatch(html, /href=|aria-current/);
  assert.match(html, /<span id="shell-nav-watchlist-tooltip" role="tooltip" class="shell-nav__tooltip">Watchlist · Coming soon<\/span>/);
  assert.match(html, /shell-nav__label">Watchlist<\//);
});

test("NavigationItem exposes the Futures placeholder with a Coming soon tooltip", () => {
  const html = render("NavigationItem", { entry: futuresEntry, active: false });
  assert.match(html, /aria-disabled="true" aria-describedby="shell-nav-futures-tooltip"/);
  assert.match(html, /role="tooltip"[^>]*>Futures · Coming soon</);
  assert.doesNotMatch(html, /href=|aria-current|data-active/);
});

test("NavigationItem labels are always in the DOM so names survive collapsing", () => {
  for (const entry of [activeEntry, inactiveEntry, unavailableEntry, futuresEntry]) {
    assert.match(render("NavigationItem", { entry, active: false }), /class="shell-nav__label"/);
  }
});

test("MobileNavigation renders four destinations, disabled Futures and one active link per route", () => {
  for (const path of ["/", "/discover", "/portfolio"]) {
    const html = render("MobileNavigation", {
      navigation: mobileNavigation(navigation),
      active: activeNavigation(path),
    });
    assert.match(html, /<nav class="shell-mobile-nav" aria-label="broker\.nav\.label">/);
    assert.deepEqual(
      Array.from(html.matchAll(/shell-mobile-nav__label">([^<]+)</g), ([, label]) => label),
      ["Home", "Discover", "Portfolio", "Futures"],
    );
    assert.match(html, /<button type="button" disabled="" title="Futures · Coming soon">/);
    assert.doesNotMatch(html, /href="\/futures"/);
    assert.ok(html.includes(`<a href="${path}" aria-current="page" data-active="true">`));
    assert.equal((html.match(/aria-current="page"/g) ?? []).length, 1);
  }
});

test("AppSidebar renders the destinations plus a collapse control", () => {
  const html = render("AppSidebar", {
    navigation,
    active: "discover",
    expanded: true,
    onToggle: () => {},
  });
  assert.match(html, /<aside class="shell-sidebar">/);
  assert.match(html, /<nav id="shell-navigation" class="shell-sidebar__nav" aria-label="broker\.nav\.label">/);
  assert.deepEqual(
    Array.from(html.matchAll(/shell-nav__label">([^<]+)</g), ([, label]) => label),
    ["Home", "Discover", "Portfolio", "Watchlist", "Futures"],
  );
  assert.match(html, /shell-nav-watchlist-tooltip/);
  assert.match(html, /shell-nav-futures-tooltip/);
  assert.match(html, /class="shell-nav__item shell-sidebar__toggle" aria-expanded="true" aria-controls="shell-navigation"/);
  assert.match(html, /shell-sidebar__label-expanded">broker\.nav\.collapse</);
  assert.match(html, /shell-sidebar__label-collapsed">broker\.nav\.expand</);
});

test("AppSidebar reports a collapsed rail through aria-expanded", () => {
  const html = render("AppSidebar", {
    navigation: [activeEntry],
    active: null,
    expanded: false,
    onToggle: () => {},
  });
  assert.match(html, /aria-expanded="false"/);
  assert.match(html, /title="broker\.nav\.expand"/);
});

test("AppHeader brands the shell with both official marks and never adds actions", () => {
  const html = render("AppHeader", { search: jsx("button", { children: "Search" }), account: jsx("button", { children: "Account" }) });
  assert.match(html, /<header class="broker-header shell-header">/);
  assert.match(html, /aria-label="brand\.name" class="shell-header__brand"/);
  assert.match(html, /shell-header__logo/);
  assert.match(html, /shell-header__mark/);
  assert.match(html, /<div class="shell-header__search"><button>Search<\/button><\/div>/);
  assert.match(html, /<div class="shell-header__actions"><button>Account<\/button><\/div>/);
  // Only the two supplied controls; no deposit/notification/settings actions.
  assert.equal((html.match(/<button/g) ?? []).length, 2);
});

test("AppHeader places an optional environment badge beside the brand", () => {
  const html = render("AppHeader", { search: null, account: null, badge: jsx("span", { children: "Mainnet · Beta" }) });
  assert.match(html, /<div class="shell-header__lead">/);
  assert.match(html, /Mainnet · Beta/);
  assert.doesNotMatch(render("AppHeader", { search: null, account: null }), /shell-environment/);
});

test("EnvironmentBadge exposes its label and a hidden explanation controlled by the button", () => {
  const html = render("EnvironmentBadge", { label: "Mainnet · Beta", description: "DeBro runs on Solana Mainnet." });
  assert.match(html, /Mainnet · Beta/);
  const button = html.match(/<button[^>]*>/u)?.[0] ?? "";
  assert.match(button, /type="button"/);
  assert.match(button, /aria-expanded="false"/);
  const controls = button.match(/aria-controls="([^"]+)"/u)?.[1];
  assert.ok(controls);
  assert.match(html, new RegExp(`<div id="${controls}"[^>]*role="note"[^>]*hidden=""`));
  assert.match(html, /DeBro runs on Solana Mainnet\./);
});
