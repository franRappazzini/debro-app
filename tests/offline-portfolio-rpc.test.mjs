import test from "node:test";
import assert from "node:assert/strict";
import { catalogResponse } from "../scripts/xstocks-fixtures/offline-catalog.mjs";

const wallet = "SysvarC1ock11111111111111111111111111111111";
const rpc = (method, params) => catalogResponse(new URL("https://api.devnet.solana.com"), { body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
test("offline balance fixture models zero, positive and failure without network access", async () => {
  const previous = process.env.DEBRO_OFFLINE_PORTFOLIO_MODE;
  try {
    for (const [mode, amount] of [["empty", 0], ["balance-positive", 1250000000]]) {
      process.env.DEBRO_OFFLINE_PORTFOLIO_MODE = mode;
      assert.equal((await rpc("getBalance", [wallet]).json()).result.value, amount);
    }
    process.env.DEBRO_OFFLINE_PORTFOLIO_MODE = "balance-error";
    assert.equal((await rpc("getBalance", [wallet]).json()).error.code, -32000);
    assert.throws(() => rpc("getBalance", ["unrecognized-wallet"]));
    assert.throws(() => rpc("unknownMethod", []));
  } finally {
    if (previous === undefined) delete process.env.DEBRO_OFFLINE_PORTFOLIO_MODE;
    else process.env.DEBRO_OFFLINE_PORTFOLIO_MODE = previous;
  }
});
