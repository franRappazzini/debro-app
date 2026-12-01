import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import * as React from "react";
import { jsx, jsxs, Fragment } from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import { resolveButtonState } from "../components/ui/state.mts";
import { fieldA11y } from "../components/ui/a11y.mts";
import { isSegmentKey, nextEnabledIndex } from "../components/ui/segmented.mts";
import { segmentToneClass } from "../components/ui/buy-sell.mts";

function cx(...values) {
  return values.filter(Boolean).join(" ");
}

const components = new Map();
const requireFrom = (name) => {
  if (name === "react") return React;
  if (name === "react/jsx-runtime") return { jsx, jsxs, Fragment };
  if (name === "./cx") return { cx };
  if (name === "./state.mts") return { resolveButtonState };
  if (name === "./a11y.mts") return { fieldA11y };
  if (name === "./segmented.mts") return { isSegmentKey, nextEnabledIndex };
  if (name === "./buy-sell.mts") return { segmentToneClass };
  if (name === "./Icon") return load("Icon");
  if (name === "./SegmentedControl") return load("SegmentedControl");
  throw new Error(`Unresolved module: ${name}`);
};

function load(name) {
  if (components.has(name)) return components.get(name);
  const source = ts.transpileModule(readFileSync(new URL(`../components/ui/${name}.tsx`, import.meta.url), "utf8"), {
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  }).outputText;
  const compiled = { exports: {} };
  components.set(name, compiled.exports);
  vm.runInNewContext(source, {
    exports: compiled.exports,
    module: compiled,
    require: requireFrom,
    console,
  });
  components.set(name, compiled.exports);
  return compiled.exports;
}

function render(name, props) {
  const Component = load(name).default;
  return renderToStaticMarkup(jsx(Component, props));
}

function renderNamed(name, exportName, props) {
  const Component = load(name)[exportName];
  return renderToStaticMarkup(jsx(Component, props));
}

test("Tabs expose distinct tab and panel associations across instances", () => {
  const Tabs = load("Tabs").default;
  const options = [{ value: "chart", label: "Chart", content: "Chart content" }, { value: "about", label: "About", content: "About content" }];
  const html = renderToStaticMarkup(jsxs("div", { children: [jsx(Tabs, { label: "Research", value: "chart", onChange() {}, options }), jsx(Tabs, { label: "Other", value: "about", onChange() {}, options })] }));
  assert.equal((html.match(/role="tablist"/g) || []).length, 2);
  assert.equal((html.match(/aria-selected="true"/g) || []).length, 2);
  const ids = [...html.matchAll(/ id="([^"]+)"/g)].map(match => match[1]);
  assert.equal(new Set(ids).size, ids.length);
  for (const [, panel] of html.matchAll(/aria-controls="([^"]+)"/g)) assert.ok(ids.includes(panel));
  assert.match(html, /role="tabpanel"/);
});

test("KeyValueList renders semantic descriptions and escapes text", () => {
  const html = render("KeyValueList", { items: [{ label: "Mint", value: "<unsafe>" }] });
  assert.match(html, /<dl/); assert.match(html, /<dt>Mint<\/dt><dd>&lt;unsafe&gt;<\/dd>/);
});

test("Button renders native semantics and disables itself while loading", () => {
  const plain = render("Button", { children: "Continue" });
  assert.match(plain, /^<button type="button" class="ds-button ds-button--primary ds-button--md"/);
  assert.match(plain, /ds-button__label">Continue<\/span><\/button>$/);
  assert.doesNotMatch(plain, /disabled/);

  const secondary = render("Button", { variant: "secondary", size: "lg", fullWidth: true, children: "Save" });
  assert.match(secondary, /class="ds-button ds-button--secondary ds-button--lg ds-button--full"/);

  const disabled = render("Button", { children: "Continue", disabled: true });
  assert.match(disabled, /disabled=""/);

  const loading = render("Button", { children: "Review", loading: true });
  assert.match(loading, /disabled=""/);
  assert.match(loading, /aria-busy="true"/);
  assert.match(loading, /data-loading="true"/);
  assert.match(loading, /ds-button__spinner/);
  assert.match(loading, /ds-button__label">Review</);
});

test("IconButton exposes a required accessible name", () => {
  const html = render("IconButton", { label: "Search", icon: "search" });
  assert.match(html, /<button type="button" aria-label="Search" class="ds-icon-button ds-icon-button--md ds-icon-button--ghost"/);
  assert.match(html, /<svg/);
  assert.match(html, /aria-hidden="true"/);
});

test("Input wires label, invalid state, hint and error ids", () => {
  const html = render("Input", {
    id: "email",
    label: "Email address",
    hint: "Use your work email.",
    error: "Enter a valid email address.",
    value: "name@example.com",
    readOnly: true,
    leading: jsx("span", { children: "icon" }),
  });
  assert.match(html, /<label class="ds-field__label" for="email">Email address<\/label>/);
  assert.match(html, /data-invalid="true"/);
  assert.match(html, /aria-invalid="true"/);
  assert.match(html, /aria-describedby="email-error email-hint"/);
  assert.match(html, /id="email-hint"/);
  assert.match(html, /id="email-error"/);
  assert.match(html, /ds-input__affix/);
});

test("Input keeps disabled state and valid state accessible", () => {
  const disabled = render("Input", { id: "reference", label: "Reference", value: "Illustrative", readOnly: true, disabled: true });
  assert.match(disabled, /disabled=""/);
  assert.match(disabled, /data-disabled="true"/);
  assert.doesNotMatch(disabled, /aria-invalid/);

  const valid = render("Input", { id: "name", label: "Name", value: "Northstar", readOnly: true });
  assert.doesNotMatch(valid, /aria-invalid|aria-describedby|data-invalid/);
});

const sideOptions = [
  { value: "buy", label: "Buy", className: "ds-segmented__option--buy" },
  { value: "sell", label: "Sell", className: "ds-segmented__option--sell" },
];

test("SegmentedControl is controlled and exposes radiogroup semantics", () => {
  const buy = render("SegmentedControl", { options: sideOptions, value: "buy", onChange: () => {}, label: "Illustrative side" });
  assert.match(buy, /role="radiogroup" aria-label="Illustrative side"/);
  assert.match(buy, /role="radio" aria-checked="true" tabindex="0" class="ds-segmented__option ds-segmented__option--buy"/);
  assert.match(buy, /role="radio" aria-checked="false" tabindex="-1" class="ds-segmented__option ds-segmented__option--sell"/);
  assert.doesNotMatch(buy, /ds-segmented__indicator|<svg|aria-hidden="true"/);

  const sell = render("SegmentedControl", { options: sideOptions, value: "sell", onChange: () => {}, label: "Illustrative side" });
  assert.match(sell, /role="radio" aria-checked="true" tabindex="0" class="ds-segmented__option ds-segmented__option--sell"/);
  assert.match(sell, /role="radio" aria-checked="false" tabindex="-1" class="ds-segmented__option ds-segmented__option--buy"/);
  assert.doesNotMatch(sell, /ds-segmented__indicator|<svg|aria-hidden="true"/);
});

test("SegmentedControl keeps disabled options out of the tab order and exposes them", () => {
  const html = render("SegmentedControl", {
    options: [
      { value: "1D", label: "1D" },
      { value: "1H", label: "1H", disabled: true },
    ],
    value: "1D",
    onChange: () => {},
    label: "Illustrative period",
  });
  assert.match(html, /aria-checked="false" disabled="" tabindex="-1"/);
  assert.match(html, /aria-checked="true" tabindex="0"/);
  assert.doesNotMatch(html, /ds-segmented__indicator|<svg/);
});

test("BuySellSelector is a thin presentational composition", () => {
  const selected = render("BuySellSelector", {
    value: "sell",
    onChange: () => {},
    buyLabel: "Buy",
    sellLabel: "Sell",
    label: "Illustrative side",
  });
  assert.match(selected, /class="ds-segmented ds-segmented--buy-sell"/);
  assert.match(selected, /role="radiogroup" aria-label="Illustrative side"/);
  assert.match(selected, /aria-checked="false" tabindex="-1" class="ds-segmented__option ds-segmented__option--buy"/);
  assert.match(selected, /aria-checked="true" tabindex="0" class="ds-segmented__option ds-segmented__option--sell"/);
  assert.doesNotMatch(selected, /ds-segmented__indicator|<svg/);
  assert.doesNotMatch(selected, /fetch|order|quote|wallet/i);
});

test("CompactControl exposes pressed state with no icon and both group layouts", () => {
  const chip = render("CompactControl", { selected: true, children: "25%" });
  assert.match(chip, /aria-pressed="true"/);
  assert.match(chip, /class="ds-chip"/);
  assert.match(chip, />25%<\/button>/);
  assert.doesNotMatch(chip, /ds-chip__indicator|<svg/);

  const unselected = render("CompactControl", { selected: false, children: "25%" });
  assert.match(unselected, /aria-pressed="false"/);
  assert.doesNotMatch(unselected, /ds-chip__indicator|<svg/);

  const group = renderNamed("CompactControl", "CompactControlGroup", { label: "Illustrative percentage", layout: "fullWidth", children: "25%" });
  assert.match(group, /role="group" aria-label="Illustrative percentage"/);
  assert.match(group, /data-layout="fullWidth"/);

  const compact = renderNamed("CompactControl", "CompactControlGroup", { label: "Illustrative percentage", children: "25%" });
  assert.match(compact, /data-layout="compact"/);
});

test("Input supports outlined and filled variants with identical accessibility wiring", () => {
  const outlined = render("Input", { id: "name", label: "Name", value: "Northstar", readOnly: true });
  assert.match(outlined, /data-variant="outlined"/);

  const filled = render("Input", { id: "search", label: "Search", variant: "filled", value: "", readOnly: true, hint: "Help" });
  assert.match(filled, /data-variant="filled"/);
  assert.match(filled, /<label class="ds-field__label" for="search">Search<\/label>/);
  assert.match(filled, /aria-describedby="search-hint"/);
});

test("Surface uses tokens through data attributes and optional border", () => {
  const html = render("Surface", { variant: "secondary", padding: "md", bordered: true, children: "Panel" });
  assert.match(html, /class="ds-panel"/);
  assert.match(html, /data-variant="secondary"/);
  assert.match(html, /data-padding="md"/);
  assert.match(html, /data-bordered="true"/);
});

test("FinancialText uses tabular styling and non-color trend cues", () => {
  const html = render("FinancialText", { tone: "positive", trendLabel: "Increase", children: "+4.23%" });
  assert.match(html, /class="ds-financial"/);
  assert.match(html, /data-tone="positive"/);
  assert.match(html, /data-variant="body"/);
  assert.match(html, /ds-visually-hidden">Increase: <\/span>/);
  assert.match(html, /<span class="ds-financial__trend" aria-hidden="true">▲<\/span>/);

  const neutral = render("FinancialText", { variant: "headline", children: "$12,500.00" });
  assert.match(neutral, /data-variant="headline"/);
  assert.doesNotMatch(neutral, /ds-financial__trend/);
});

test("StateMessage uses alert semantics for errors and status for other states", () => {
  const error = render("StateMessage", { kind: "error", title: "Something went wrong", description: "Try again." });
  assert.match(error, /role="alert"/);
  assert.match(error, /data-kind="error"/);
  assert.match(error, /ds-state__title">Something went wrong</);

  const empty = render("StateMessage", { kind: "empty", title: "Nothing here yet" });
  assert.match(empty, /role="status"/);
  assert.match(empty, /data-kind="empty"/);

  const stale = render("StateMessage", { kind: "stale", title: "Showing older data" });
  assert.match(stale, /role="status"/);
});

test("Skeleton is decorative unless a localized label is supplied", () => {
  const decorative = render("Skeleton", { width: "50%", height: 14 });
  assert.match(decorative, /aria-hidden="true"/);
  assert.match(decorative, /data-radius="small"/);
  assert.match(decorative, /style="width:50%;height:14px"/);

  const labelled = render("Skeleton", { label: "Loading" });
  assert.match(labelled, /role="status" aria-label="Loading"/);
});
