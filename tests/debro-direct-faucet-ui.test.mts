import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { getI18n } from "../lib/i18n/index.mts";
import { FAUCET_SOL_DISPLAY, FAUCET_SOL_LAMPORTS } from "../lib/debro-direct/faucet/amounts.mts";
import { faucetStatus, faucetViewState } from "../lib/debro-direct/faucet/status.mts";

test("all user-facing states are explicit and distribution is never shown as available", () => {
  const base = { loaded: true, available: false, wallet: "wallet", busy: false, outcome: null } as const;
  assert.equal(faucetViewState({ ...base, loaded: false }), "loading");
  assert.equal(faucetViewState(base), "unavailable");
  assert.equal(faucetViewState({ ...base, available: true, wallet: null }), "no-wallet");
  assert.equal(faucetViewState({ ...base, available: true, busy: true }), "processing");
  assert.equal(faucetViewState({ ...base, available: true, outcome: "success" }), "success");
  assert.equal(faucetViewState({ ...base, available: true, outcome: "cooldown" }), "cooldown");
  assert.equal(faucetViewState({ ...base, available: true, outcome: "error" }), "error");
  assert.equal(faucetViewState({ ...base, available: true }), "eligible");
  assert.equal(faucetStatus("disabled").available, false);
});

test("the public status contract exposes all three fixed amounts including 0.05 SOL", () => {
  const status = faucetStatus(null);
  assert.equal(status.available, true);
  assert.equal(status.reason, null);
  assert.deepEqual(status.amounts.map((amount) => [amount.symbol, amount.amount]), [
    ["dSTOCK", "2"], ["dUSDC", "20"],
  ]);
  assert.equal(status.solAmount, "0.05 SOL");
  assert.equal(status.solAmount, FAUCET_SOL_DISPLAY, "display must track the authoritative constant");
  assert.equal(FAUCET_SOL_LAMPORTS, BigInt(50_000_000));
});

test("the catalog carries the SOL label and no stale 'DeBro does not send SOL' copy", () => {
  const { t } = getI18n();
  assert.equal(t("direct.faucet.solAmountLabel"), "Devnet SOL");
  assert.match(t("direct.faucet.intro"), /0\.05 SOL/u);
  assert.match(t("direct.faucet.notice"), /0\.05/u);
  assert.match(t("direct.faucet.sol"), /0\.05 Devnet SOL/u);
  const catalog = readFileSync(new URL("../lib/i18n/catalogs/en.mts", import.meta.url), "utf8");
  assert.doesNotMatch(catalog, /DeBro does not send SOL|trusted Solana Devnet source/iu);
});

test("demo-token UI hides internals and keeps the claim button non-functional", () => {
  const panel = readFileSync(new URL("../app/debro-direct/demo-tokens/demo-tokens-panel.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(panel, /JSON\.stringify|unsignedBase64|signedTransaction|signature|instruction/u);
  assert.match(panel, /disabled/u);
  assert.doesNotMatch(panel, /onClick=\{\(\) => void/u);
  const nav = readFileSync(new URL("../app/debro-direct/direct-nav.tsx", import.meta.url), "utf8");
  assert.match(nav, /\/debro-direct\/demo-tokens/u);
  assert.match(nav, /aria-current/u);
  const { t } = getI18n();
  assert.match(t("direct.faucet.notice"), /no financial value/u);
});

test("Trading UI uses broker copy without exposing Maker State internals", () => {
  const panel = readFileSync(new URL("../app/debro-direct/direct-trading-panel.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(panel, /direct\.field\.makerState/u);
  assert.doesNotMatch(panel, /direct\.ata\.future/u);
  assert.match(panel, /direct\.form\.buy/u);
  assert.match(panel, /direct\.form\.sell/u);
  assert.match(panel, /direct\.form\.price/u);
  const { t } = getI18n();
  assert.equal(t("direct.success.orderPlaced"), "Order placed");
  assert.equal(t("direct.success.tradeExecuted"), "Trade executed");
  assert.equal(t("direct.success.accountReady"), "Account ready");
});
