import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import { createRequestLimit, privateHeaders } from "../lib/portfolio/api.mts";

const route = ts.transpileModule(readFileSync(new URL("../app/api/trading/transfer-capacity/route.ts", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText;

async function capacityRequest({ enabled = true, token = "valid", wallet = "fixture-wallet", params,
  held = false, authorize = true, fail = false, maxRequests = 12 } = {}) {
  const compiled = { exports: {} };
  const identity = { userId: "fixture-user", sessionId: "fixture-session", expiresAt: 2, selectedWallet: wallet };
  const authorizations = [];
  const searchParams = new URLSearchParams(params ?? { wallet });
  vm.runInNewContext(route, {
    exports: compiled.exports, module: compiled, URLSearchParams, Response,
    process: { env: enabled ? { DEBRO_CANARY_WITHDRAW_ENABLED: "true" } : {} },
    require: id => {
      if (id.includes("portfolio/api")) return { privateHeaders, createRequestLimit: () => createRequestLimit(Date.now, maxRequests) };
      if (id.includes("canary-runtime")) return { getCanaryRuntime: async () => ({
        reader: { authorize: async (value, selected) => { authorizations.push([value, selected]); return authorize ? identity : null; } },
        storage: { hasHeldReservations: async () => { if (fail) throw new Error("synthetic private failure"); return held; } },
      }) };
      throw Error(id);
    },
  });
  const response = await compiled.exports.GET({
    cookies: { get: () => ({ value: token }) },
    nextUrl: { searchParams },
  });
  return { response, body: await response.json(), authorizations };
}

test("withdraw preflight requires a verified session and associated wallet", async () => {
  const ok = await capacityRequest();
  assert.equal(ok.response.status, 200);
  assert.deepEqual(ok.body, { pendingOrders: false });
  assert.match(ok.response.headers.get("cache-control"), /private, no-store/u);
  assert.deepEqual(ok.authorizations, [["valid", "fixture-wallet"]]);
  assert.deepEqual((await capacityRequest({ held: true })).body, { pendingOrders: true });
  for (const options of [{ token: null }, { authorize: false }]) {
    const result = await capacityRequest(options);
    assert.equal(result.response.status, 401);
    assert.deepEqual(result.body, { error: "unauthorized" });
  }
});

test("withdraw preflight stays disabled by default and validates the exact request", async () => {
  assert.equal((await capacityRequest({ enabled: false })).response.status, 404);
  for (const options of [{ wallet: "" }, { params: { wallet: "fixture-wallet", extra: "1" } }, { params: {} }]) {
    const result = await capacityRequest(options);
    assert.equal(result.response.status, 400);
    assert.deepEqual(result.body, { error: "invalid_request" });
  }
});

test("withdraw preflight is rate limited and hides storage failures", async () => {
  const limited = await capacityRequest({ maxRequests: 0 });
  assert.equal(limited.response.status, 429);
  assert.equal(limited.response.headers.get("retry-after"), "60");
  const failed = await capacityRequest({ fail: true });
  assert.equal(failed.response.status, 503);
  assert.deepEqual(failed.body, { error: "capacity_unavailable" });
});
