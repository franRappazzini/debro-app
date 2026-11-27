/** Offline tests for the closed-code Devnet RPC transport boundary. */

import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { resolve as resolveServerOnly } from "./fixtures/server-only-loader.mjs";

registerHooks({ resolve: resolveServerOnly });

const { createFaucetRpcTransport } = await import("../lib/debro-direct/faucet/rpc-transport.mts");
const {
  FaucetRpcHttpError, FaucetRpcRateLimitError, classifyFaucetRpcFailureDetailed,
} = await import("../lib/debro-direct/faucet/payout-diagnostics.mts");

const url = "https://rpc.devnet.example.invalid";

function mockFetch(body: unknown, status = 200) {
  const calls: { body: string; signal?: unknown }[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (_url: unknown, init: { body: string; signal?: unknown }) => {
    calls.push({ body: init.body, signal: init.signal });
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = original; } };
}

test("a JSON-RPC 429 body is converted into a closed typed error before Kit can mask it", async () => {
  const mocked = mockFetch({
    jsonrpc: "2.0", id: "1", error: { code: 429, message: "Connection rate limits exceeded" },
  });
  try {
    const transport = createFaucetRpcTransport(url);
    await assert.rejects(
      transport({ payload: { jsonrpc: "2.0", id: "1", method: "getBalance", params: [] } }),
      (error: unknown) => error instanceof FaucetRpcRateLimitError,
    );
    assert.deepEqual(classifyFaucetRpcFailureDetailed(new FaucetRpcRateLimitError()),
      { code: "rpc-rate-limited", rpcErrorCode: 429 });
  } finally {
    mocked.restore();
  }
});

test("bigint request parameters and integer responses keep Kit wire semantics", async () => {
  const mocked = mockFetch({ jsonrpc: "2.0", id: "1", result: { context: { slot: 42 }, value: 8988062480 } });
  try {
    const transport = createFaucetRpcTransport(url);
    const result = await transport({
      payload: { jsonrpc: "2.0", id: "1", method: "getMinimumBalanceForRentExemption", params: [BigInt(165)] },
    });
    assert.match(mocked.calls[0]!.body, /\[165\]/u);
    assert.deepEqual(result, {
      jsonrpc: "2.0", id: "1", result: { context: { slot: BigInt(42) }, value: BigInt(8988062480) },
    });
  } finally {
    mocked.restore();
  }
});

test("non-rate-limit RPC errors pass through unchanged for Kit to classify", async () => {
  const response = { jsonrpc: "2.0", id: "1", error: { code: -32016, message: "Minimum context slot not reached" } };
  const mocked = mockFetch(response);
  try {
    const transport = createFaucetRpcTransport(url);
    const result = await transport({ payload: { jsonrpc: "2.0", id: "1", method: "sendTransaction", params: [] } });
    assert.equal(Number((result as { error: { code: unknown } }).error.code), -32016);
  } finally {
    mocked.restore();
  }
});

test("HTTP 429 and other non-2xx responses are classified without reading their bodies", async () => {
  for (const [status, expected] of [[429, FaucetRpcRateLimitError], [500, FaucetRpcHttpError]] as const) {
    const mocked = mockFetch("<html>upstream error</html>", status);
    try {
      const transport = createFaucetRpcTransport(url);
      await assert.rejects(
        transport({ payload: { jsonrpc: "2.0", id: "1", method: "getBalance", params: [] } }),
        (error: unknown) => error instanceof expected,
      );
      const instance = status === 429 ? new FaucetRpcRateLimitError() : new FaucetRpcHttpError(status);
      assert.deepEqual(classifyFaucetRpcFailureDetailed(instance),
        status === 429 ? { code: "rpc-rate-limited", rpcErrorCode: 429 } : { code: "rpc-error", rpcErrorCode: null });
    } finally {
      mocked.restore();
    }
  }
});

test("integer tokens above Number.MAX_SAFE_INTEGER remain exact bigints", async () => {
  const mocked = mockFetch(
    '{"jsonrpc":"2.0","id":"1","result":{"context":{"slot":526850812},"value":9007199254740993}}',
  );
  try {
    const transport = createFaucetRpcTransport(url);
    const result = await transport({
      payload: { jsonrpc: "2.0", id: "1", method: "getBalance", params: [] },
    }) as { result: { context: { slot: unknown }; value: unknown } };
    assert.equal(result.result.value, BigInt("9007199254740993"));
    assert.equal(typeof result.result.value, "bigint");
    assert.equal(result.result.context.slot, BigInt(526_850_812));
  } finally {
    mocked.restore();
  }
});

test("the transport never captures payloads, URLs, headers or error messages", async () => {
  const source = await import("node:fs").then(({ readFileSync }) =>
    readFileSync(new URL("../lib/debro-direct/faucet/rpc-transport.mts", import.meta.url), "utf8"));
  assert.doesNotMatch(source, /console\.(log|warn|error|info)/u);
  assert.doesNotMatch(source, /debro_direct_faucet_devnet_keypair/u);
  assert.doesNotMatch(source, /authorization|Bearer/u);
});
