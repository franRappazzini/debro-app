/** Offline regression coverage for the wallet-aware demo guide and login polish. */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import type { ComponentType, ReactNode } from "react";
import { jsx as realJsx, jsxs as realJsxs, Fragment } from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import { getI18n } from "../lib/i18n/index.mts";
import { demoFundsReady, demoOnboardingState, onboardingDismissalKey } from "../lib/debro-direct/onboarding.mts";
import type { TradeHistoryEntry } from "../lib/debro-direct/trading-ledger.mts";
import type { DirectSnapshotDTO } from "../lib/debro-direct/types.mts";

const snapshot = (overrides: Partial<DirectSnapshotDTO> = {}): DirectSnapshotDTO => ({
  network: "devnet", genesisHash: "hash", checkedAt: "2026-01-01T00:00:00Z",
  market: {} as DirectSnapshotDTO["market"], orders: [], walletAddress: "wallet-a",
  lamports: "50000000",
  tokens: [
    { symbol: "dSTOCK", mint: "base", associatedTokenAccount: "ata-base", exists: true, balance: "2000000", balanceDisplay: "2" },
    { symbol: "dUSDC", mint: "quote", associatedTokenAccount: "ata-quote", exists: true, balance: "20000000", balanceDisplay: "20" },
  ],
  onboarding: null, error: null, ...overrides,
});
const entry = (operation: string, status: string): TradeHistoryEntry => ({
  id: "trade", status, createdAt: "2026-01-01T00:00:00Z", signature: "signature",
  operation, side: null, outcome: status === "finalized" && operation === "create" ? "placed" : "pending",
}) as TradeHistoryEntry;
const state = (overrides: Partial<Parameters<typeof demoOnboardingState>[0]> = {}) => demoOnboardingState({
  snapshot: null, history: null, latestTrade: null, dismissed: false, ...overrides,
});

test("a new wallet starts on step one and only an authoritative snapshot funds step two", () => {
  assert.equal(state(), "unfunded", "loading data never completes a step");
  assert.equal(state({ snapshot: snapshot({ error: "rpc-unavailable" }) }), "unfunded");
  assert.equal(state({ snapshot: snapshot({ tokens: null }) }), "unfunded");
  assert.equal(state({ snapshot: snapshot({ lamports: "0" }) }), "unfunded");
  assert.equal(state({ snapshot: snapshot({ lamports: undefined }) }), "unfunded");
  assert.equal(state({ snapshot: snapshot({ tokens: [{ symbol: "dSTOCK", mint: "base", associatedTokenAccount: "ata", exists: true, balance: "0", balanceDisplay: "0" }] }) }), "unfunded");
  assert.equal(state({ snapshot: snapshot() }), "funded");
  assert.equal(demoFundsReady(snapshot({ lamports: "not-a-number" })), false);
  assert.equal(demoFundsReady(snapshot({ tokens: [{ symbol: "dUSDC", mint: "quote", associatedTokenAccount: "ata", exists: true, balance: "1", balanceDisplay: "0.000001" }] })), true);
});

test("only a finalized create or fill hides the guide", () => {
  for (const operation of ["create", "fill"]) {
    assert.equal(state({ history: [entry(operation, "finalized")] }), "hidden");
    const latestTrade = { id: "trade", status: "finalized", review: { intent: { operation } } } as Parameters<typeof demoOnboardingState>[0]["latestTrade"];
    assert.equal(state({ latestTrade }), "hidden");
  }
  for (const operation of ["setup", "cancel"]) {
    assert.equal(state({ snapshot: snapshot(), history: [entry(operation, "finalized")] }), "funded");
  }
  assert.equal(state({ snapshot: snapshot(), history: [entry("create", "pending")] }), "funded");
  assert.equal(state({ history: null }), "unfunded", "unavailable history never hides the guide");
  assert.equal(state({ dismissed: true, snapshot: snapshot(), history: [entry("fill", "finalized")] }), "hidden");
});

test("dismissal keys are isolated per selected wallet", () => {
  assert.equal(onboardingDismissalKey("wallet-a"), "debro:demo-onboarding:dismissed:wallet-a");
  assert.notEqual(onboardingDismissalKey("wallet-a"), onboardingDismissalKey("wallet-b"));
  const walletPanel = readFileSync(new URL("../app/debro-direct/direct-wallet-panel.tsx", import.meta.url), "utf8");
  assert.match(walletPanel, /const key = user\?\.id \+ ":" \+ selected\.address;/u);
  assert.match(walletPanel, /<DirectTradingPanel key=\{key\}/u, "wallet state is remounted per selected wallet");
});

const componentSource = ts.transpileModule(
  readFileSync(new URL("../app/debro-direct/demo-onboarding.tsx", import.meta.url), "utf8"),
  { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
).outputText;

type RuntimeProps = { className?: unknown; [key: string]: unknown };
type RuntimeJsx = (tag: unknown, props: RuntimeProps | null, key?: unknown) => unknown;

function loadOnboarding() {
  const storage = new Map<string, string>();
  let hydrated = false;
  let locallyDismissed = false;
  const captured: Array<RuntimeProps> = [];
  const record = (inner: RuntimeJsx): RuntimeJsx => (tag, props, key) => {
    if (tag === "button" && props) captured.push(props);
    return inner(tag, props, key);
  };
  const compiled = { exports: {} as Record<string, unknown> };
  const sandbox = {
    exports: compiled.exports, module: compiled, Error,
    window: { sessionStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => { storage.set(key, String(value)); },
    } },
    require(name: string) {
      if (name === "react/jsx-runtime") return {
        jsx: record(realJsx as RuntimeJsx), jsxs: record(realJsxs as RuntimeJsx), Fragment,
      };
      if (name === "react") return {
        useState: () => [locallyDismissed, (next: boolean) => { locallyDismissed = next; }] as const,
        useSyncExternalStore: (_subscribe: unknown, getSnapshot: () => boolean, getServerSnapshot: () => boolean) =>
          hydrated ? getSnapshot() : getServerSnapshot(),
      };
      if (name === "next/link") return { default: ({ href, children, ...rest }: {
        href: string; children: ReactNode; [key: string]: unknown;
      }) => realJsx("a", { href, ...rest, children }) };
      if (name.includes("i18n")) return { getI18n };
      if (name.includes("/onboarding")) return { demoOnboardingState, onboardingDismissalKey };
      throw new Error(`Unexpected import ${name}`);
    },
  };
  vm.runInNewContext(componentSource, sandbox);
  const Component = compiled.exports.default as ComponentType<Record<string, unknown>>;
  const render = (props: Record<string, unknown>) => renderToStaticMarkup(realJsx(Component, props));
  return {
    render, storage,
    hydrate: () => { hydrated = true; },
    buttons: () => captured.splice(0),
  };
}

test("the rendered card stays compact, informational and wallet aware", () => {
  const { render, buttons, hydrate, storage } = loadOnboarding();
  const props = { walletAddress: "wallet-a", snapshot: null, history: null, latestTrade: null };
  assert.equal(render(props), "", "session state is hidden until hydration");
  hydrate();
  const html = render(props);
  assert.match(html, /direct-onboarding/u);
  assert.match(html, /<ol class="direct-onboardingSteps" role="list">/u);
  assert.match(html, /data-current="true" aria-current="step"[\s\S]*?Get demo funds/u);
  assert.match(html, /Get started with DeBro/u);
  assert.match(html, /Start trading in two simple steps\./u);
  assert.match(html, /Claim free demo assets and SOL on Solana Devnet\./u);
  assert.match(html, /Place your first order/u);
  assert.match(html, /Explore the order book, buy or sell, and confirm your trade\./u);
  assert.match(html, /href="\/demo-tokens"/u);
  assert.doesNotMatch(html, /Connect Wallet|Sign in/u, "authenticated users see no auth step");
  assert.equal(buttons().find(button => button.className === "direct-onboardingClose")?.["aria-label"], "Dismiss getting started guide");

  const funded = loadOnboarding();
  funded.render(props);
  funded.hydrate();
  const fundedHtml = funded.render({ ...props, snapshot: snapshot() });
  assert.match(fundedHtml, /data-complete="true"/u);
  assert.match(fundedHtml, /aria-current="step"[\s\S]*?Place your first order/u);
  assert.match(fundedHtml, /Current step/u);
  assert.doesNotMatch(fundedHtml, /href="\/demo-tokens"/u, "funded step one no longer prompts for funds");

  const finalized = loadOnboarding();
  finalized.render(props);
  finalized.hydrate();
  assert.equal(finalized.render({ ...props, history: [entry("fill", "finalized")] }), "");
  assert.equal(storage.size, 0, "trade finalization never writes a dismissal");
});

test("manual dismissal is stored for the current session and scoped to the wallet", () => {
  const harness = loadOnboarding();
  const props = { walletAddress: "wallet-a", snapshot: null, history: null, latestTrade: null };
  harness.render(props);
  harness.hydrate();
  assert.match(harness.render(props), /Get started with DeBro/u);
  const close = harness.buttons().find(button => button.className === "direct-onboardingClose");
  assert.equal(typeof close?.onClick, "function");
  (close as { onClick: () => void }).onClick();
  assert.equal(harness.render(props), "");
  assert.equal(harness.storage.get(onboardingDismissalKey("wallet-a")), "1");
  assert.equal(harness.storage.has(onboardingDismissalKey("wallet-b")), false);
});

test("login copy is current while its full-width button and focus styles remain", () => {
  assert.equal(getI18n().t("auth.demo"), "Hackathon demo. Trading uses test assets on Solana Devnet. No real funds are involved.");
  const catalog = readFileSync(new URL("../lib/i18n/catalogs/en.mts", import.meta.url), "utf8");
  assert.doesNotMatch(catalog, /Trading is unavailable/u);
  const css = readFileSync(new URL("../app/auth/auth.css", import.meta.url), "utf8");
  assert.match(css, /\.auth-card \{[^}]*text-align: center/u);
  assert.match(css, /\.auth-brand \{[^}]*display: block;[^}]*margin: 0 auto/u);
  assert.match(css, /\.auth-card button, \.auth-status button \{ width: 100%/u);
  assert.match(css, /\.auth-card button:focus-visible/u);
});

test("the trading ticket keeps exactly one discreet demo funds link", () => {
  const trading = readFileSync(new URL("../app/debro-direct/direct-trading-panel.tsx", import.meta.url), "utf8");
  assert.equal(trading.match(/href="\/demo-tokens"/gu)?.length, 1);
  assert.match(trading, /<Link className="direct-fundsLink" href="\/demo-tokens">\{t\("demo\.getFunds"\)\}<\/Link>/u);
  const css = readFileSync(new URL("../app/debro-direct/direct.css", import.meta.url), "utf8");
  assert.match(css, /\.broker-shell \.direct-fundsLink/u);
});
