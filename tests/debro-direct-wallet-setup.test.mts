import assert from "node:assert/strict";
import test from "node:test";
import { getI18n } from "../lib/i18n/index.mts";
import { walletSetupState } from "../lib/debro-direct/view.mts";

const missingBoth = [
  { exists: false },
  { exists: false },
] as const;
const oneMissing = [
  { exists: true },
  { exists: false },
] as const;
const allPresent = [
  { exists: true },
  { exists: true },
] as const;

test("a new wallet's missing demo token accounts are an expected setup state", () => {
  assert.equal(walletSetupState(null, null), "unknown");
  assert.equal(walletSetupState({ complete: false, missingTokenAccounts: 2 }, missingBoth), "new-wallet");
  assert.equal(walletSetupState({ complete: false, missingTokenAccounts: 1 }, oneMissing), "partial");
  assert.equal(walletSetupState({ complete: true, missingTokenAccounts: 0 }, allPresent), "ready");
});

test("setup messages are human-readable and do not expose raw onboarding JSON", () => {
  const { t } = getI18n();
  const messages = [t("direct.setup.new"), t("direct.setup.partial"), t("direct.setup.ready")];
  for (const message of messages) {
    assert.doesNotMatch(message, /\{|missingTokenAccounts|setupInstructionCount|"complete"/u);
  }
  assert.match(t("direct.setup.new"), /expected/u);
  assert.doesNotMatch(t("direct.setup.new"), /faucet/u);
});
