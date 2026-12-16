import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import { jsx, jsxs, Fragment } from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import { getI18n } from "../lib/i18n/index.mts";
import * as explorer from "../lib/portfolio/explorer.mts";
import { positionAccounts, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "../lib/portfolio/explorer.mts";

function render(accounts, cluster = "mainnet") {
  const source = ts.transpileModule(readFileSync(new URL("../app/broker/token-account-links.tsx", import.meta.url), "utf8"),
    { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS } }).outputText;
  const compiled = { exports: {} };
  vm.runInNewContext(source, { module: compiled, exports: compiled.exports, require: name => {
    if (name === "react/jsx-runtime") return { jsx, jsxs, Fragment };
    if (name === "@/lib/i18n/index.mts") return { getI18n };
    if (name === "@/lib/portfolio/explorer.mts") return explorer;
    throw Error(name);
  } });
  return renderToStaticMarkup(jsx(compiled.exports.default, { accounts, cluster }));
}

const wallet = "11111111111111111111111111111111";
const mint = "XDmChzKHMWhtW6vSf4NEAFV7wiVptdMJu3BEBQZV5wc";
const ata = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
const legacy = "6QN8b6mHuwL2rL1Sr4uk1akzmmb99xLqJbLd9xHozP1c";
const evidence = [
  { address: ata, owner: wallet, mint, program: TOKEN_2022_PROGRAM_ID, state: "initialized", isAta: true },
  { address: legacy, owner: wallet, mint, program: TOKEN_PROGRAM_ID, state: "initialized", isAta: false },
];

test("Each verified account is its own external Explorer link with a distinct accessible name", () => {
  const html = render(positionAccounts(evidence, [wallet], mint));
  assert.match(html, new RegExp(`href="https://explorer\\.solana\\.com/account/${ata}"`, "u"));
  assert.match(html, new RegExp(`href="https://explorer\\.solana\\.com/account/${legacy}"`, "u"));
  assert.match(html, /target="_blank"/u);
  assert.match(html, /rel="noopener noreferrer"/u);
  assert.match(html, /Token-2022 · ATA · 9WzD…AWWM · 1\/2/u);
  assert.match(html, /SPL Token · 6QN8…zP1c · 2\/2/u);
  // An ATA is labelled as one, but never presented as the whole holding.
  assert.equal((html.match(/<a /gu) ?? []).length, 2);
});

test("Devnet links are explicit and Mainnet links are the default", () => {
  assert.match(render(positionAccounts(evidence, [wallet], mint), "devnet"), /cluster=devnet/u);
  assert.doesNotMatch(render(positionAccounts(evidence, [wallet], mint), "mainnet"), /cluster=/u);
});

test("No verified account renders an explained placeholder instead of a fabricated link", () => {
  const html = render([]);
  assert.doesNotMatch(html, /explorer\.solana\.com/u);
  assert.match(html, /No verified token account/u);
});

test("Invalid account evidence never becomes a link", () => {
  const html = render([{ address: "ata", program: TOKEN_PROGRAM_ID, state: "initialized", isAta: true }]);
  assert.doesNotMatch(html, /explorer\.solana\.com/u);
});
