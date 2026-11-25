import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { getI18n } from "../lib/i18n/index.mts";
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

test("H3C corrections: completed signing text, Maker State PDA, no duplicate faucet note", () => {
  const panel = readFileSync(new URL("../app/debro-direct/direct-wallet-panel.tsx", import.meta.url), "utf8");
  assert.match(panel, /direct\.prepare\.signed/u);
  assert.match(panel, /direct\.field\.makerState/u);
  assert.doesNotMatch(panel, /direct\.ata\.future/u);
  const { t } = getI18n();
  assert.match(t("direct.prepare.signed"), /NOT cryptographically verified/u);
  assert.equal(t("direct.field.makerState"), "Maker State PDA");
  assert.doesNotMatch(t("direct.prepare.ready"), /Awaiting your wallet signature/u);
  assert.doesNotMatch(t("direct.prepare.signed"), /Awaiting your wallet signature/u);
});
