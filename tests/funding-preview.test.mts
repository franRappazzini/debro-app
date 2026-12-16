import assert from "node:assert/strict";
import test from "node:test";
import { fundingPreviewRequest, isLoopback, mainnetFundingOptions } from "../lib/portfolio/funding-preview.mts";
const valid = { mode: "development", flag: "true", hostname: "localhost", sessionValid: true, expiresAt: 300, selected: "owned", associatedWallets: ["owned"], fetchedAt: 100_000, failed: false, now: 110_000 };
test("preview requires development, explicit flag, loopback, valid session and fresh owned wallet", () => {
  assert.ok(fundingPreviewRequest(valid));
  for (const patch of [{ mode: "production" }, { mode: "test" }, { flag: undefined }, { flag: "false" }, { hostname: "example.com" }, { hostname: "localhost.example.com" }, { sessionValid: false }, { expiresAt: 110 }, { expiresAt: NaN }, { selected: "other" }, { selected: null }, { associatedWallets: [] }, { fetchedAt: undefined }, { now: 160_000 }, { failed: true }]) assert.equal(fundingPreviewRequest({ ...valid, ...patch }), null);
});
test("only valid loopback hosts pass", () => {
  for (const host of ["localhost", "127.0.0.1", "127.12.0.4", "[::1]", "::1"]) assert.equal(isLoopback(host), true);
  for (const host of ["0.0.0.0", "127.0.0.256", "127.1", "127.00.0.1", "example.com", "localhost.example.com"]) assert.equal(isLoopback(host), false);
});
test("funding request always uses manual Solana Devnet and explicit test warning", () => {
  const request = fundingPreviewRequest(valid)!;
  assert.equal(request.address, "owned"); assert.equal(request.options.chain, "solana:devnet");
  assert.equal(request.options.defaultFundingMethod, "manual");
  assert.match(request.options.uiConfig.receiveFundsSubtitle, /Devnet.*Do not send real funds/u);
});
test("Mainnet native funding selects the explicit Mainnet chain and lets Privy choose the method", () => {
  assert.equal(mainnetFundingOptions.chain, "solana:mainnet");
  assert.equal("defaultFundingMethod" in mainnetFundingOptions, false);
  assert.equal("asset" in mainnetFundingOptions, false);
});
