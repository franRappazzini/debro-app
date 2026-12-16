import assert from "node:assert/strict";
import { test } from "node:test";
import { selectWebMarketReader } from "../lib/market-data/web-provider.mts";

test("web provider selection switches and rolls back without changing the shared default", async () => {
  const ids = ["aaplx"];
  const options = { includeHistory: false, signal: new AbortController().signal };
  const calls: string[] = [];
  const defaultRead = async () => {
    calls.push("coingecko");
    return { assets: [], retrievedAt: 1 };
  };
  const candidate = async (receivedIds?: readonly string[], receivedOptions?: { includeHistory: boolean; signal?: AbortSignal }) => {
    assert.equal(receivedIds, ids);
    assert.equal(receivedOptions, options);
    calls.push("jupiter");
    return { assets: [], retrievedAt: 2, provider: "jupiter" as const };
  };

  assert.deepEqual(await selectWebMarketReader(defaultRead)(ids, options), { assets: [], retrievedAt: 1 });
  const candidateOnly = selectWebMarketReader(defaultRead, {
    provider: "jupiter",
    read: candidate,
  });
  assert.deepEqual(await candidateOnly(ids, options), { assets: [], retrievedAt: 2, provider: "jupiter" });
  assert.equal((await defaultRead()).retrievedAt, 1);
  assert.deepEqual(await selectWebMarketReader(defaultRead, { provider: "coingecko" })(ids, options),
    { assets: [], retrievedAt: 1 });
  assert.deepEqual(calls, ["coingecko", "jupiter", "coingecko", "coingecko"]);
});

test("candidate errors never silently fall back to differently sourced data", async () => {
  const upstreamFailure = new Error("fixture unavailable");
  const candidate = selectWebMarketReader(async () => assert.fail("Unexpected CoinGecko call"), {
    provider: "jupiter", read: async () => { throw upstreamFailure; },
  });
  await assert.rejects(candidate(), error => error === upstreamFailure);
});
