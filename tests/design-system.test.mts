import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { nextEnabledIndex } from "../components/ui/segmented.mts";
import { resolveButtonState } from "../components/ui/state.mts";
import { fieldA11y } from "../components/ui/a11y.mts";
import { segmentToneClass } from "../components/ui/buy-sell.mts";
import { readPercent, readSide, readTheme, readUnit } from "../app/design-system/specimen-data.mts";
import { ticketAmountLabelKey, ticketDenomination, ticketReviewKey } from "../app/design-system/ticket-data.mts";
import { specimenAvailable } from "../lib/design-system/specimen.mts";

function read(relativePath: string): string {
  return readFileSync(new URL(relativePath, import.meta.url), "utf8");
}

test("loading buttons disable themselves and expose a busy state while keeping their label", () => {
  assert.deepEqual(resolveButtonState({}), { disabled: false, loading: false, ariaBusy: undefined });
  assert.deepEqual(resolveButtonState({ disabled: true }), { disabled: true, loading: false, ariaBusy: undefined });
  assert.deepEqual(resolveButtonState({ loading: true }), { disabled: true, loading: true, ariaBusy: "true" });
  assert.deepEqual(resolveButtonState({ disabled: true, loading: true }), { disabled: true, loading: true, ariaBusy: "true" });
});

test("segmented keyboard navigation wraps, skips disabled options and supports Home and End", () => {
  const disabled = [false, true, false, false];
  assert.equal(nextEnabledIndex(4, 0, "ArrowRight", disabled), 2);
  assert.equal(nextEnabledIndex(4, 2, "ArrowLeft", disabled), 0);
  assert.equal(nextEnabledIndex(4, 3, "ArrowRight", disabled), 0);
  assert.equal(nextEnabledIndex(4, 0, "ArrowLeft", disabled), 3);
  assert.equal(nextEnabledIndex(4, 2, "Home", disabled), 0);
  assert.equal(nextEnabledIndex(4, 0, "End", disabled), 3);
  assert.equal(nextEnabledIndex(3, 1, "ArrowRight", [false, false, true]), 0);
  assert.equal(nextEnabledIndex(0, 0, "ArrowRight"), -1);
  assert.equal(nextEnabledIndex(2, 0, "ArrowRight", [true, true]), -1);
});

test("Buy and Sell selected styling is a pure presentational mapping", () => {
  assert.equal(segmentToneClass("buy"), "ds-segmented__option--buy");
  assert.equal(segmentToneClass("sell"), "ds-segmented__option--sell");
  const css = read("../components/ui/ui.css");
  assert.match(css, /\.ds-segmented__option--buy\[aria-checked="true"\]/);
  assert.match(css, /\.ds-segmented__option--sell\[aria-checked="true"\]/);
  assert.match(css, /var\(--ds-color-buy-bg\)/);
  assert.match(css, /var\(--ds-color-sell-bg\)/);
});

test("broker content surfaces share one elevation token while nested surfaces stay flat", () => {
  const globals = read("../app/globals.css");
  const broker = read("../app/broker/broker.css");
  const surface = read("../components/ui/Surface.tsx");
  assert.match(surface, /data-variant=\{variant\}/);
  assert.match(globals, /--ds-shadow-surface: [^;]+;/);
  assert.match(broker, /\.broker-main \.ds-panel:not\(\[data-variant="secondary"\]\) \{ box-shadow: var\(--ds-shadow-surface\); \}/);
  assert.match(broker, /\.broker-main \.ds-panel \.ds-panel \{ box-shadow: none; \}/);
});

test("input invalid state associates both hint and error text", () => {
  assert.deepEqual(fieldA11y({ id: "email" }), {
    invalid: false,
    describedBy: undefined,
    errorId: undefined,
    hintId: undefined,
  });
  assert.deepEqual(fieldA11y({ id: "email", hint: "Help", error: "Invalid" }), {
    invalid: true,
    describedBy: "email-error email-hint",
    errorId: "email-error",
    hintId: "email-hint",
  });
});

test("specimen query helpers accept only supported values", () => {
  assert.equal(readTheme("dark"), "dark");
  assert.equal(readTheme("light"), "light");
  assert.equal(readTheme(undefined), "light");
  assert.equal(readTheme("neon"), "light");
  assert.equal(readSide("sell"), "sell");
  assert.equal(readSide("buy"), "buy");
  assert.equal(readSide("short"), "buy");
  assert.equal(readPercent("50"), "50");
  assert.equal(readPercent("max"), "max");
  assert.equal(readPercent("90"), "25");
  assert.equal(readUnit("units"), "units");
  assert.equal(readUnit("usd"), "usd");
  assert.equal(readUnit(undefined), "usd");
  assert.equal(readUnit("shares"), "usd");
});

test("ticket copy follows the selected unit and side", () => {
  assert.equal(ticketDenomination("usd", "USD", "NSTx"), "USD");
  assert.equal(ticketDenomination("units", "USD", "NSTx"), "NSTx");
  assert.equal(ticketAmountLabelKey("usd"), "designSystem.ticket.amountLabelUsd");
  assert.equal(ticketAmountLabelKey("units"), "designSystem.ticket.amountLabelUnits");
  assert.equal(ticketReviewKey("buy"), "designSystem.ticket.reviewBuy");
  assert.equal(ticketReviewKey("sell"), "designSystem.ticket.reviewSell");
});

test("the interactive specimen is available only in local development", () => {
  assert.equal(specimenAvailable({ NODE_ENV: "development" }), true);
  assert.equal(specimenAvailable({ NODE_ENV: "production" }), false);
  assert.equal(specimenAvailable({ NODE_ENV: "test" }), false);
  assert.equal(specimenAvailable({}), false);

  const page = read("../app/design-system/page.tsx");
  assert.match(page, /specimenAvailable\(\)/);
  assert.match(page, /notFound\(\)/);

  const layout = read("../app/design-system/layout.tsx");
  assert.match(layout, /index: false/);
  assert.match(layout, /follow: false/);

  const navigation = read("../app/broker/broker-data.mts");
  assert.doesNotMatch(navigation, /design-system/);
});

test("dark tokens are scoped to the specimen and never activated by the OS", () => {
  const css = read("../app/globals.css");
  assert.match(css, /\.ds-specimen\[data-theme="dark"\]\s*\{/);
  assert.doesNotMatch(css, /prefers-color-scheme/);
  assert.doesNotMatch(css, /localStorage|sessionStorage|matchMedia/);

  const tokens = [
    "--ds-color-bg",
    "--ds-color-surface",
    "--ds-color-surface-secondary",
    "--ds-color-brand",
    "--ds-color-text",
    "--ds-color-text-muted",
    "--ds-color-action-bg",
    "--ds-color-action-fg",
    "--ds-color-buy-bg",
    "--ds-color-buy-fg",
    "--ds-color-sell-bg",
    "--ds-color-sell-fg",
    "--ds-color-border",
    "--ds-color-border-strong",
    "--ds-color-focus",
    "--ds-color-hover",
    "--ds-color-active",
    "--ds-color-selected-bg",
    "--ds-color-selected-fg",
    "--ds-color-control-bg",
    "--ds-color-control-fg",
    "--ds-color-control-selected-bg",
    "--ds-color-control-selected-fg",
    "--ds-color-positive",
    "--ds-color-negative",
    "--ds-color-warning",
    "--ds-color-error",
    "--ds-color-skeleton",
    "--ds-radius-panel",
    "--ds-radius-input",
    "--ds-radius-compact",
    "--ds-radius-small",
    "--ds-radius-pill",
    "--ds-radius-circle",
    "--ds-space-1",
    "--ds-space-9",
    "--ds-font-size-h1",
    "--ds-font-size-auxiliary",
  ];
  for (const token of tokens) assert.ok(css.includes(`${token}:`), `missing semantic token ${token}`);

  assert.match(css, /--ds-radius-panel: 12px/);
  assert.match(css, /--ds-radius-input: 10px/);
  assert.match(css, /--ds-radius-compact: 8px/);
  assert.match(css, /--ds-radius-small: 6px/);
  assert.match(css, /--ds-radius-pill: 9999px/);
  assert.match(css, /--ds-radius-circle: 50%/);
});

test("the specimen scopes theme state locally and only hints the root color-scheme", () => {
  const specimen = read("../app/design-system/specimen.tsx");
  assert.match(specimen, /data-theme=\{theme\}/);
  assert.doesNotMatch(specimen, /localStorage|sessionStorage|matchMedia/);
  assert.match(specimen, /const root = document\.documentElement/);
  assert.match(specimen, /root\.style\.colorScheme = theme === "dark" \? "dark" : "light"/);
  assert.match(specimen, /root\.style\.colorScheme = previous/);
  assert.doesNotMatch(specimen, /document\.documentElement\.(?:dataset|setAttribute|classList)/);
});

test("shared component styles contain no raw color values", () => {
  const css = read("../components/ui/ui.css");
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b/);
  assert.doesNotMatch(css, /\brgba?\(/);
});

test("existing focus and skeleton surfaces consume the new semantic tokens", () => {
  const globals = read("../app/globals.css");
  const broker = read("../app/broker/broker.css");
  const auth = read("../app/auth/auth.css");
  assert.match(globals, /:focus-visible \{[^}]*var\(--ds-color-focus\)/);
  assert.equal((broker.match(/var\(--ds-color-skeleton\)/g) ?? []).length, 2);
  assert.match(auth, /\.auth-skeleton :where\(\.ds-skeleton\) \{[^}]*var\(--ds-color-skeleton\)/);
  assert.match(auth, /\.ds-panel\.auth-card \{[^}]*width: min\(100%, 400px\)/);
  assert.match(auth, /\.auth-brand \{[\s\S]*?var\(--ds-color-brand\)[\s\S]*?mask: url\("\/brand\/debro-logo\.svg"\)/);
});

test("the focusable Market info scroll region keeps a visible focus indicator", () => {
  const broker = read("../app/broker/broker.css");
  const detail = read("../app/broker/asset-detail.tsx");
  const market = /<Surface[^>]*className="detail-market"[^>]*tabIndex=\{0\}/u.exec(detail)?.[0] ?? "";
  assert.match(market, /role="region"/);
  assert.match(market, /aria-label=/);
  assert.match(broker, /\.detail-market:focus-visible \{[^}]*outline:2px solid var\(--ds-color-focus\)/);
});

test("selected segments and chips use fills and weight without icons, underlines or permanent outlines", () => {
  const globals = read("../app/globals.css");
  const ui = read("../components/ui/ui.css");
  const segment = read("../components/ui/SegmentedControl.tsx");
  const chip = read("../components/ui/CompactControl.tsx");
  assert.match(globals, /--ds-color-border-strong: #767981/);
  assert.match(globals, /--ds-color-border-strong: #9A9DA6/);
  assert.doesNotMatch(globals, /--ds-color-selected-border/);
  assert.doesNotMatch(ui, /box-shadow: inset 0 0 0 1px var\(--ds-color-selected-border\)/);
  assert.doesNotMatch(ui, /__indicator/);
  assert.doesNotMatch(segment, /Icon|__indicator|name="check"/);
  assert.doesNotMatch(chip, /Icon|__indicator|name="check"/);
  assert.match(ui, /\.ds-segmented__option\[aria-checked="true"\] \{[^}]*font-weight: 600;/);
  assert.match(ui, /\.ds-chip\[aria-pressed="true"\] \{[^}]*font-weight: 600;/);
  const segmentAndChipStyles = [...ui.matchAll(/\.ds-(?:segmented__option|chip)[^{]*\{[^}]*\}/g)].map(match => match[0]).join("\n");
  assert.doesNotMatch(segmentAndChipStyles, /text-decoration-line:\s*underline|text-decoration-thickness|text-underline-offset/);
  assert.match(ui, /\.ds-chip:not\(:disabled\):not\(\[aria-pressed="true"\]\):hover/);
});

test("filled inputs keep the accessible boundary and tokenized surface", () => {
  const input = read("../components/ui/Input.tsx");
  const ui = read("../components/ui/ui.css");
  assert.match(input, /variant\?: InputVariant/);
  assert.match(input, /variant = "outlined"/);
  assert.match(input, /data-variant=\{variant\}/);
  assert.match(ui, /\.ds-input \{[^}]*border: 1px solid var\(--ds-color-border-strong\)/);
  assert.match(ui, /\.ds-input\[data-variant="filled"\] \{[^}]*border: 0;[^}]*border-bottom: 1px solid var\(--ds-color-border-strong\)/);
  assert.match(ui, /\.ds-input\[data-variant="filled"\] \{[^}]*background: var\(--ds-color-surface-secondary\)/);
  assert.match(ui, /\.ds-input\[data-invalid="true"\]\[data-variant="filled"\] \{ border-bottom-color: var\(--ds-color-error\)/);
});

test("compact control groups support intrinsic and full-width layouts", () => {
  const chip = read("../components/ui/CompactControl.tsx");
  const ui = read("../components/ui/ui.css");
  assert.match(chip, /layout\?: CompactControlGroupLayout/);
  assert.match(chip, /layout = "compact"/);
  assert.match(chip, /data-layout=\{layout\}/);
  assert.match(ui, /\.ds-chip-group\[data-layout="fullWidth"\] \{[^}]*gap: var\(--ds-space-2\)/);
  assert.match(ui, /\.ds-chip-group\[data-layout="fullWidth"\] \.ds-chip \{[^}]*flex: 1 1 0[^}]*background: var\(--ds-color-control-bg\)/);
  assert.match(ui, /\.ds-chip-group\[data-layout="fullWidth"\] \.ds-chip\[aria-pressed="true"\] \{[^}]*background: var\(--ds-color-control-selected-bg\)/);
});

test("shared components stay free of providers, wallets, data access and financial execution", () => {
  const files = [
    "Surface.tsx",
    "Button.tsx",
    "IconButton.tsx",
    "Input.tsx",
    "SegmentedControl.tsx",
    "BuySellSelector.tsx",
    "CompactControl.tsx",
    "FinancialText.tsx",
    "Skeleton.tsx",
    "StateMessage.tsx",
    "Icon.tsx",
    "index.ts",
  ];
  for (const file of files) {
    const source = read(`../components/ui/${file}`);
    for (const forbidden of ["@privy-io", "@solana", "jupiter", "xstocks", "useSession", "useWallet", "fetch(", "@/app/"]) {
      assert.ok(!source.includes(forbidden), `${file} must not reference ${forbidden}`);
    }
  }
});

test("button, icon button and input sources wire native accessibility semantics", () => {
  const button = read("../components/ui/Button.tsx");
  assert.match(button, /disabled=\{state\.disabled\}/);
  assert.match(button, /aria-busy=\{state\.ariaBusy\}/);
  assert.match(button, /type=\{type\}/);
  assert.match(button, /type = "button"/);

  const iconButton = read("../components/ui/IconButton.tsx");
  assert.match(iconButton, /label: string/);
  assert.match(iconButton, /aria-label=\{label\}/);

  const input = read("../components/ui/Input.tsx");
  assert.match(input, /htmlFor=\{id\}/);
  assert.match(input, /aria-invalid=\{a11y\.invalid \? true : undefined\}/);
  assert.match(input, /aria-describedby=\{a11y\.describedBy\}/);
  assert.match(input, /aria-hidden="true"/);
});

test("the shared UI barrel exposes every required component", () => {
  const barrel = read("../components/ui/index.ts");
  for (const name of [
    "Surface",
    "Button",
    "IconButton",
    "Input",
    "SegmentedControl",
    "BuySellSelector",
    "CompactControl",
    "FinancialText",
    "Skeleton",
    "StateMessage",
    "Icon",
  ]) {
    assert.match(barrel, new RegExp(`default as ${name}`));
  }
});

test("official DeBro SVG geometry remains byte-identical", () => {
  for (const [name, expected] of [
    ["debro-icon.svg", "2af9e893444443f24c15f6360b82d523889a5c660c6f7515abdca690e8aa16b1"],
    ["debro-logo.svg", "c2d5ee80bb4f19c6bfab4916b42988eb4edb9cfef72da0662403436df810d131"],
    ["debro-logo-vertical.svg", "6e9b30df1227e7e3b5b7fcd290317e3192704c7e945d07d4f7c4f5286de10545"],
  ]) {
    const source = readFileSync(new URL(`../public/brand/${name}`, import.meta.url));
    assert.equal(createHash("sha256").update(source).digest("hex"), expected);
  }
});
