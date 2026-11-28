import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import vm from "node:vm";
import { jsx as realJsx, jsxs as realJsxs, Fragment } from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import { getI18n } from "../lib/i18n/index.mts";
import { shortenAddress } from "../lib/debro-direct/view.mts";
import { isStaleRequest, visibleValue } from "../lib/debro-direct/wallet/state.mts";
import { faucetViewState } from "../lib/debro-direct/faucet/status.mts";

const walletA = "F32MTtH3AUvN3tkC4ubCFqzzNiYUbp2vw2ZdWmJ8RRVf";
const walletB = "976z3xF7CaYHm5ayY1sPSVDKH8RS48jAji12sGdeq3e8";
const status = {
  available: false, reason: "disabled", cooldownHours: 24, solAmount: "0.05 SOL",
  amounts: [
    { symbol: "dSTOCK", mint: "mint-stock", amount: "2" },
    { symbol: "dUSDC", mint: "mint-usdc", amount: "20" },
  ],
};
const snapshot = (symbol) => ({
  network: "devnet", genesisHash: "g", checkedAt: "now", orders: [], walletAddress: null,
  market: {}, tokens: [{ symbol, balanceDisplay: symbol === "dSTOCK" ? "2" : "20", exists: true }],
  onboarding: null, error: null,
});
const settle = () => new Promise((resolve) => setImmediate(resolve));

/** Render the real panel source with only React hooks and Privy mocked. */
function loadPanel(fetchImpl) {
  const source = ts.transpileModule(
    readFileSync(new URL("../app/debro-direct/demo-tokens/demo-tokens-panel.tsx", import.meta.url), "utf8"),
    { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
  ).outputText;
  const compiled = { exports: {} };
  const slots = [];
  const effects = [];
  const captured = [];
  let hookIndex = 0;
  let selected = walletA;
  const react = {
    useState(initial) {
      const index = hookIndex++;
      if (slots[index] === undefined) slots[index] = { value: initial };
      const slot = slots[index];
      return [slot.value, (next) => { slot.value = typeof next === "function" ? next(slot.value) : next; }];
    },
    useEffect(fn) { hookIndex++; effects.push({ fn, cleanup: undefined }); return undefined; },
  };
  const record = (jsx, tag, props, key) => { captured.push({ type: tag, props }); return jsx(tag, props, key); };
  const jsxRuntime = {
    jsx: (type, props, key) => record(realJsx, type, props, key),
    jsxs: (type, props, key) => record(realJsxs, type, props, key),
    Fragment,
  };
  vm.runInNewContext(source, {
    exports: compiled.exports, module: compiled, Error, fetch: fetchImpl,
    require(name) {
      if (name === "react") return react;
      if (name === "react/jsx-runtime") return jsxRuntime;
      if (name.includes("i18n")) return { getI18n };
      if (name === "@privy-io/react-auth") return { usePrivy: () => ({ login() {} }) };
      if (name.includes("debro-direct/view")) return { shortenAddress };
      if (name.includes("privy-adapter")) {
        return { useDirectWallet: () => ({ ready: true, authenticated: true, selected: { address: selected }, wallets: [] }) };
      }
      if (name.includes("wallet/state")) return { isStaleRequest, visibleValue };
      if (name.includes("faucet/status")) return { faucetViewState };
      if (name === "@/lib/data/demo-assets.mts") return { announceDemoAssetsChanged() {} };
      if (name === "./faucet-claim-controls") {
        return { default: () => { throw new Error("Disabled faucet rendered claim controls"); } };
      }
      throw new Error(`Unexpected import: ${name}`);
    },
  });
  return {
    render(address = selected) {
      selected = address;
      hookIndex = 0;
      effects.length = 0;
      captured.length = 0;
      return renderToStaticMarkup(realJsx(compiled.exports.default, { status }));
    },
    setup() { for (const effect of effects) effect.cleanup = effect.fn(); },
    cleanup() { for (const effect of effects) effect.cleanup?.(); },
    buttons: () => captured.filter((entry) => entry.type === "button"),
    slots,
  };
}

test("the panel shows all three fixed amounts with the i18n SOL label", () => {
  const panel = loadPanel(async () => ({ ok: true, json: async () => snapshot("dSTOCK") }));
  const rendered = panel.render();
  assert.match(rendered, /dSTOCK/u);
  assert.match(rendered, /dUSDC/u);
  assert.match(rendered, /Devnet SOL/u);
  assert.match(rendered, /0\.05 SOL/u);
  const source = readFileSync(new URL("../app/debro-direct/demo-tokens/demo-tokens-panel.tsx", import.meta.url), "utf8");
  assert.match(source, /t\("direct\.faucet\.solAmountLabel"\)/u);
  assert.doesNotMatch(source, />Devnet SOL</u, "the label comes from the catalog, not a hardcoded string");
});

test("a failed Devnet read shows an inline error with a working retry, then recovers", async () => {
  let calls = 0;
  const panel = loadPanel(async () => {
    calls += 1;
    if (calls === 1) throw new Error("network down");
    return { ok: true, json: async () => snapshot("dSTOCK") };
  });
  assert.match(panel.render(), /Reading your Devnet balances/u);
  panel.setup();
  await settle();

  const failed = panel.render();
  assert.match(failed, /Devnet balances could not be read/u);
  assert.doesNotMatch(failed, /Reading your Devnet balances/u);
  assert.match(failed, /role="alert"/u);
  assert.doesNotMatch(failed, /Error:|network down|JSON/u);
  const retry = panel.buttons().find((button) => button.props.children === "Retry Devnet read");
  assert.ok(retry, "retry action is rendered");
  retry.props.onClick();
  assert.equal(panel.slots[1].value, 1, "retry changes the reload key");

  panel.render();
  panel.setup();
  await settle();
  const recovered = panel.render();
  assert.match(recovered, /dSTOCK/u);
  assert.doesNotMatch(recovered, /Devnet balances could not be read/u);
  assert.equal(calls, 2);
});

test("late responses from a previously selected wallet are ignored", async () => {
  let resolveA;
  const panel = loadPanel(async (url) => {
    if (url.includes(walletA)) {
      return new Promise((resolve) => { resolveA = resolve; });
    }
    return { ok: true, json: async () => snapshot("dUSDC") };
  });
  panel.render(walletA);
  panel.setup();
  panel.cleanup();

  panel.render(walletB);
  panel.setup();
  await settle();
  assert.match(panel.render(), /dUSDC/u);

  resolveA({ ok: true, json: async () => snapshot("dSTOCK") });
  await settle();
  const afterLate = panel.render();
  assert.match(afterLate, /dUSDC/u);
  // dSTOCK is legitimately listed as a fixed amount; only the wallet-scoped
  // balances section must keep ignoring the late dSTOCK snapshot.
  const balances = afterLate.split('aria-labelledby="faucet-balances-title"')[1]
    ?.split('aria-labelledby="faucet-claim-title"')[0] ?? "";
  assert.doesNotMatch(balances, /dSTOCK/u);
  assert.equal(visibleValue(panel.slots[0].value, walletB).state, "success");
  assert.equal(isStaleRequest(walletA, walletB), true);
});
