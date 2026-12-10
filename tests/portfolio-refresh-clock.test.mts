import assert from "node:assert/strict";
import test from "node:test";
import { portfolioRefreshIntervalMs, portfolioRefreshOptions, associationValidityMs, associationOptions } from "../lib/data/portfolio.mts";
import { portfolioRefreshMs } from "../lib/portfolio/funds-view.mts";

test("the selected Mainnet wallet owns one foreground refresh interval before the display staleness boundary", () => {
  const options = portfolioRefreshOptions(true);
  assert.equal(options.refetchInterval, portfolioRefreshIntervalMs);
  assert.ok(portfolioRefreshIntervalMs < portfolioRefreshMs);
  assert.equal(options.refetchIntervalInBackground, false);
  assert.equal(options.refetchOnWindowFocus, true);
  assert.equal(options.refetchOnReconnect, true);
  // Devnet keeps its existing cadence.
  assert.deepEqual(portfolioRefreshOptions(false), {});
  // Wallet association keeps its independent, shorter validity cadence.
  assert.equal(associationOptions.refetchOnWindowFocus, false);
  assert.equal(associationOptions.staleTime, 110_000);
  assert.ok(associationValidityMs > associationOptions.staleTime);
});
