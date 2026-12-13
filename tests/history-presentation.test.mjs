import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import React from "react";
import { jsx, jsxs, Fragment } from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import { getI18n } from "../lib/i18n/index.mts";
import { exactQuantity } from "../lib/portfolio/view.mts";
import { abbreviated, signatureLinkModule, syntheticSignature } from "./fixtures/transaction-signature-link.mjs";

function render(trade, expanded = false) {
  const source = ts.transpileModule(readFileSync(new URL("../app/broker/investment-history.tsx", import.meta.url), "utf8"), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS } }).outputText;
  const compiled = { exports: {} };
  vm.runInNewContext(source, { module: compiled, exports: compiled.exports, process: { env: { NEXT_PUBLIC_DEBRO_CANARY: "true" } }, require: name => {
    if (name === "react") return { Fragment, useId: React.useId, useState: initial => [initial === false ? expanded : initial, () => {}] };
    if (name === "react/jsx-runtime") return { jsx, jsxs, Fragment };
    if (name === "@tanstack/react-query") return { useQuery: () => ({ data: { trades: [trade], nextCursor: null } }) };
    if (name === "@/components/ui") return { Button: () => null, Pagination: () => null, StateMessage: () => null };
    if (name === "@/lib/data/investment-history.mts") return { investmentHistoryOptions: () => ({}) };
    if (name === "@/lib/i18n/index.mts") return { getI18n };
    if (name === "@/lib/portfolio/view.mts") return { exactQuantity };
    if (name === "./wallet-session") return { useWalletSession: () => ({ selected: { address: "wallet" }, sessionScope: "scope" }) };
    if (name === "./transaction-signature-link") return signatureLinkModule;
    throw Error(name);
  } });
  return renderToStaticMarkup(jsx(compiled.exports.default, {}));
}
const trade = { id: "1", side: "buy", asset: { symbol: "AAPLx", mint: "mint" }, quantity: "0.123456789", blockTimeMs: 0,
  investment: { usdc: "10.123456", nativeCosts: "0.000005", outputFee: "0.00001", signature: syntheticSignature(53) },
  funding: { usdc: "2", solReceived: "0.01", nativeCosts: "0.000005", outputFee: "0.000001", signature: syntheticSignature(71) } };

test("history displays compact summary and preserves exact separate funding and investment evidence", () => {
  const collapsed = render(trade);
  assert.match(collapsed, /aria-expanded="false"/); assert.match(collapsed, /class="history-detail-row" hidden/);
  const html = render(trade, true);
  for (const value of ["0.123456789", "10.123456 USDC", "0.00001 AAPLx", "2 USDC", "0.01 SOL", "0.000001 SOL", "Funding debit", "deducted from output"]) assert.ok(html.includes(value), value);
  assert.match(html, /aria-expanded="true"/);
  for (const { signature } of [trade.investment, trade.funding]) {
    assert.ok(html.includes(`href="https://explorer.solana.com/tx/${signature}"`));
    assert.ok(html.includes(`>${abbreviated(signature)}</span>`));
    assert.ok(!html.replaceAll(`href="https://explorer.solana.com/tx/${signature}"`, "").includes(signature));
  }
});

test("shared link preserves the exact Devnet signature and refuses malformed or missing values", () => {
  const renderLink = signature => renderToStaticMarkup(jsx(signatureLinkModule.default, {
    signature, cluster: "devnet", label: "Transfer transaction", fallback: "Signature unavailable",
  }));
  const signature = syntheticSignature(142);
  const html = renderLink(signature);
  assert.ok(html.includes(`href="https://explorer.solana.com/tx/${signature}?cluster=devnet"`));
  assert.ok(html.includes(`aria-label="Transfer transaction · ${abbreviated(signature)} · Open in Solana Explorer in a new tab"`));
  assert.match(html, /target="_blank" rel="noopener noreferrer"/);
  for (const invalid of [null, "provider-action-id", "z".repeat(88), "a".repeat(64), signature + "\n"]) {
    assert.equal(renderLink(invalid), "Signature unavailable");
  }
});

test("sell and missing evidence retain truthful labels and no invented transaction link", () => {
  const html = render({ ...trade, side: "sell", blockTimeMs: null, investment: { usdc: null, nativeCosts: null, outputFee: null, signature: null }, funding: null }, true);
  for (const value of ["Sell", "Trade proceeds", "Block time unavailable", "Signature unavailable", "Linked funding receipt unavailable"]) assert.ok(html.includes(value), value);
  assert.doesNotMatch(html, /explorer\.solana\.com/);
});
