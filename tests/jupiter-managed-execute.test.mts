import assert from "node:assert/strict";
import { test } from "node:test";
import { createManagedJupiterExecute } from "../lib/transactions/jupiter-adapter.mts";

const request = {
  requestId: "provider-request-1",
  signedTransaction: "c2lnbmVk",
  lastValidBlockHeight: "123",
  inputAtoms: "1000000",
  outputAtoms: "200000",
  minimumOutputAtoms: "198000",
};

test("managed execute preserves Jupiter's actionable failure", async () => {
  let sent: { url: string; init?: RequestInit } | undefined;
  const execute = createManagedJupiterExecute("fixture-key", async (url, init) => {
    sent = { url: String(url), init };
    return Response.json({ status: "Failed", code: -2003, error: "RFQ quote expired." });
  });

  assert.deepEqual(await execute(request), {
    kind: "rejected", code: -2003, message: "RFQ quote expired.",
  });
  assert.equal(sent?.url, "https://api.jup.ag/swap/v2/execute");
  assert.deepEqual(JSON.parse(String(sent?.init?.body)), {
    signedTransaction: request.signedTransaction,
    requestId: request.requestId,
    lastValidBlockHeight: request.lastValidBlockHeight,
  });
  assert.equal(new Headers(sent?.init?.headers).get("x-api-key"), "fixture-key");
});

test("managed execute keeps server failures ambiguous instead of inviting a duplicate dispatch", async () => {
  const execute = createManagedJupiterExecute("fixture-key", async () =>
    Response.json({ error: "temporary provider failure" }, { status: 500 }));
  assert.deepEqual(await execute(request), { kind: "ambiguous", reason: "response" });
});
