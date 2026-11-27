import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { jsx as realJsx, jsxs as realJsxs, Fragment } from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import { getI18n } from "../lib/i18n/index.mts";
import { resolve as resolveServerOnly } from "./fixtures/server-only-loader.mjs";

registerHooks({ resolve: resolveServerOnly });
const { historyEntry, publicTrade } = await import("../lib/debro-direct/trading-ledger.mts");

const source = ts.transpileModule(
  readFileSync(new URL("../app/debro-direct/transaction-progress.tsx", import.meta.url), "utf8"),
  { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
).outputText;
const compiled = { exports: {} };
vm.runInNewContext(source, {
  exports: compiled.exports, module: compiled, Error,
  require(name) {
    if (name === "react/jsx-runtime") return { jsx: realJsx, jsxs: realJsxs, Fragment };
    if (name.includes("i18n")) return { getI18n };
    throw new Error(`Unexpected import ${name}`);
  },
});
const { default: Progress, progressTitle } = compiled.exports;
const { t } = getI18n();
const render = (props) => renderToStaticMarkup(realJsx(Progress, { phase: "preparing", ...props }));

test("every lifecycle phase has a distinct, accessible status", () => {
  assert.equal(progressTitle("preparing", "order"), "Preparing your order");
  assert.equal(progressTitle("account", "order"), "Preparing your account for trading");
  assert.equal(progressTitle("approval", "order"), "Approve in your wallet");
  assert.equal(progressTitle("approval", "account"), "Approve account preparation in your wallet");
  assert.equal(progressTitle("submitting", "order"), "Submitting your transaction");
  assert.equal(progressTitle("confirming", "order"), "Confirming on Solana");

  for (const phase of ["preparing", "account", "approval", "submitting", "confirming"]) {
    const html = render({ phase });
    assert.match(html, /aria-busy="true"/u, phase);
    assert.match(html, /direct-spinner/u, phase);
    assert.match(html, /role="status"/u, phase);
  }
  for (const [phase, text] of [["preparing", "Preparing your transaction…"], ["approval", "Confirm the transaction in your wallet."],
    ["submitted", "Transaction submitted to Solana."], ["confirming", "Waiting for confirmation…"]]) {
    const html = render({ phase, toast: true });
    assert.ok(html.includes(text));
    assert.match(html, /direct-toast/u);
  }
  const success = render({ phase: "success", message: t("direct.success.tradeExecuted") });
  assert.match(success, /aria-busy="false"/u);
  assert.match(success, /Trade executed/u);
  const failure = render({ phase: "failure", message: t("direct.error.rejected") });
  assert.match(failure, /role="alert"/u);
  assert.match(failure, /You rejected the request/u);
});

test("long waits stay honest and recovery actions are explicit", () => {
  const html = render({ phase: "confirming", longWait: true,
    signature: "5".repeat(64), onRetry: () => {}, onDismiss: () => {} });
  assert.match(html, /This is taking longer than expected\. We(?:&#x27;|')re still checking your transaction\./u);
  assert.match(html, /Try again/u);
  assert.match(html, /Dismiss/u);
  assert.match(html, /explorer\.solana\.com/u);
});

test("normal flows never ask for a manual status check or a refresh", () => {
  const panel = readFileSync(new URL("../app/debro-direct/direct-trading-panel.tsx", import.meta.url), "utf8");
  const faucet = readFileSync(new URL("../app/debro-direct/demo-tokens/faucet-claim-controls.tsx", import.meta.url), "utf8");
  for (const [name, sourceText] of [["trading", panel], ["faucet", faucet]]) {
    assert.doesNotMatch(sourceText, /Check Status|checkClaim|Resume Claim|resumeClaim/u, name);
    assert.doesNotMatch(sourceText, /setTimeout\(\s*\(\)\s*=>\s*(authorize|submit|claim)\(/u, name);
  }
  assert.match(panel, /action: "status"/u);
  assert.match(faucet, /action|mode: "status"/u);
  assert.match(panel, /visibilitychange/u);
  assert.match(faucet, /visibilitychange/u);
  assert.match(panel, /pollAttempts\.current/u, "polling attempts are a ref, not an effect dependency");
  assert.match(panel, /\[api, busy, mode, status, tradeId, pollEpoch, loadHistory, uncertain\]/u);
  assert.doesNotMatch(panel, /pollCount/u);
});

test("responsive, accessible UI uses real history and never invents success", () => {
  const css = readFileSync(new URL("../app/debro-direct/direct.css", import.meta.url), "utf8");
  assert.match(css, /@media \(max-width: 48rem\)/u);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/u);
  const panel = readFileSync(new URL("../app/debro-direct/direct-trading-panel.tsx", import.meta.url), "utf8");
  const activity = readFileSync(new URL("../app/debro-direct/trading-activity.tsx", import.meta.url), "utf8");
  assert.match(activity, /role="tablist"/u);
  assert.match(render({ toast: true }), /aria-live="polite"/u);
  assert.match(panel, /tabIndex=/u);
  assert.match(panel, /action: "history"/u);
  assert.doesNotMatch(panel, /setHistory\(\[/u, "history only comes from the wallet-scoped API");
  assert.match(panel, /next\.status === "finalized"/u);
  assert.equal((panel.match(/setPhase\("success"\)/gu) ?? []).length, 2, "only finalized trade and setup paths announce success");
});

test("journal outcomes distinguish placement, execution, cancellation and failure", () => {
  const base = {
    id: "id", status: "finalized", signature: "sig", preparation: { review: { intent: { operation: "create", side: "bid" } } },
    closes_order: null, refund_atoms: null, created_at: "2026-11-27T00:00:00Z",
  };
  assert.equal(historyEntry(base).outcome, "placed");
  assert.equal(historyEntry({ ...base, preparation: { review: { intent: { operation: "fill", side: "ask" } } }, closes_order: true }).outcome, "executed");
  assert.equal(historyEntry({ ...base, preparation: { review: { intent: { operation: "fill", side: "ask" } } }, closes_order: false }).outcome, "partial");
  assert.equal(historyEntry({ ...base, preparation: { review: { intent: { operation: "cancel", order: "x" } } } }).outcome, "canceled");
  assert.equal(historyEntry({ ...base, preparation: { review: { intent: { operation: "setup" } } } }).outcome, "ready");
  assert.equal(historyEntry({ ...base, status: "failed" }).outcome, "failed");
  assert.equal(historyEntry({ ...base, status: "pending" }).outcome, "pending");
  assert.equal(publicTrade({ ...base, preparation: { ...base.preparation, followUp: { operation: "create", side: "bid", price: "1", lots: "1" } } }).followUp.operation, "create");
});
