import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import { privateHeaders } from "../lib/portfolio/api.mts";

const route = ts.transpileModule(
  readFileSync(new URL("../app/api/trading/canary-operation/route.ts", import.meta.url), "utf8"),
  { compilerOptions: { module: ts.ModuleKind.CommonJS } },
).outputText;

const LEGACY = "30a31688-1580-49bc-904b-03d0c151c000";

async function operationRoute({ runtime, body, native = true }) {
  const compiled = { exports: {} };
  vm.runInNewContext(route, {
    exports: compiled.exports,
    module: compiled,
    Response,
    console,
    require: (id) => {
      if (id.includes("auth/mobile"))
        return { requestToken: () => "fixture-token", nativeMutation: (request) => request.native === true };
      if (id.includes("auth/identity")) return { sessionCacheScope: () => "fixture-scope" };
      if (id.includes("portfolio/api")) return { privateHeaders };
      if (id.includes("canary-operation-limit")) return { createCanaryOperationLimit: () => () => true };
      if (id.includes("canary-review-diagnostics")) return { CanaryReviewFailure: class extends Error {} };
      if (id.includes("signing-diagnostics"))
        return { isSigningTraceId: () => false, parseSigningDiagnostic: () => null };
      if (id.includes("canary-runtime")) return { getCanaryRuntime: async () => runtime };
      if (id.includes("jupiter-managed-trading")) return { JupiterManagedTradingFailure: class extends Error {} };
      if (id.includes("mainnet-canary"))
        return { investmentAsset: (id) => ["aaplx", "googlx", "qqqx"].includes(id) };
      throw Error(id);
    },
  });
  const headers = {
    "content-length": String(JSON.stringify(body).length),
    "x-debro-session-scope": "fixture-scope",
    ...(native ? {} : { "sec-fetch-site": "same-origin", "content-type": "application/json" }),
  };
  const request = {
    native,
    headers: { get: (key) => headers[key.toLowerCase()] ?? null },
    cookies: { get: () => undefined },
    json: async () => body,
  };
  const response = await compiled.exports.POST(request);
  return { response, body: await response.json() };
}

function fixtureRuntime({
  unresolved = null,
  reconcile = {},
  held = false,
  managed = { operationId: null },
  status = null,
} = {}) {
  const calls = [];
  return {
    calls,
    reader: { authorize: async () => ({ userId: "fixture-user", sessionId: "fixture-session" }) },
    managedTrading: {
      current: async (...args) => {
        calls.push(["current", ...args]);
        return managed;
      },
      status: async (...args) => {
        calls.push(["status", ...args]);
        return status;
      },
    },
    storage: {
      unresolved: async (_owner, assetId) => {
        calls.push(["unresolved", assetId]);
        return unresolved;
      },
      hasHeldReservations: async (wallet) => {
        calls.push(["held", wallet]);
        return held;
      },
    },
    investment: {
      reconcile: async (_token, _wallet, id) => {
        calls.push(["reconcile", id]);
        return typeof reconcile === "function" ? reconcile(id) : reconcile;
      },
    },
  };
}

const current = (assetId = "aaplx") => ({ wallet: "fixture-wallet", action: "current", assetId });

test("a legacy expired, released, unsubmitted operation does not block a fresh review", async () => {
  const runtime = fixtureRuntime({
    unresolved: LEGACY,
    reconcile: { status: "expired", expiredUnsubmitted: true },
  });
  const { body } = await operationRoute({ runtime, body: current() });
  assert.deepEqual(body, { operationId: null });
  assert.ok(runtime.calls.some(([name, id]) => name === "reconcile" && id === LEGACY));
});

test("repeated Review order requests never return the same expired UUID", async () => {
  const runtime = fixtureRuntime({
    unresolved: LEGACY,
    reconcile: { status: "expired", expiredUnsubmitted: true },
  });
  for (let attempt = 0; attempt < 3; attempt++)
    assert.equal((await operationRoute({ runtime, body: current() })).body.operationId, null);
});

test("a genuinely pending operation keeps blocking", async () => {
  const runtime = fixtureRuntime({
    unresolved: LEGACY,
    reconcile: { status: "pending", submittedAt: 123 },
  });
  assert.equal((await operationRoute({ runtime, body: current() })).body.operationId, LEGACY);
});

test("a held reservation or funding continuation stays protected", async () => {
  const held = fixtureRuntime({
    unresolved: LEGACY,
    reconcile: { status: "expired", expiredUnsubmitted: true },
    held: true,
  });
  assert.equal((await operationRoute({ runtime: held, body: current() })).body.operationId, LEGACY);
  const funding = fixtureRuntime({
    unresolved: LEGACY,
    reconcile: { status: "expired", expiredUnsubmitted: true, fundingId: "funding-1" },
  });
  assert.equal((await operationRoute({ runtime: funding, body: current() })).body.operationId, LEGACY);
});

test("explicit historical status lookup still reconciles the old operation", async () => {
  const runtime = fixtureRuntime({
    reconcile: { status: "expired", expiredUnsubmitted: true },
  });
  const { body } = await operationRoute({
    runtime,
    body: { wallet: "fixture-wallet", action: "status", operationId: LEGACY },
  });
  assert.equal(body.status, "expired");
  assert.ok(runtime.calls.some(([name, id]) => name === "reconcile" && id === LEGACY));
});

test("existing successful trading behavior is unchanged when nothing is outstanding", async () => {
  const runtime = fixtureRuntime();
  assert.deepEqual((await operationRoute({ runtime, body: current("googlx") })).body, { operationId: null });
  const settled = fixtureRuntime({
    unresolved: LEGACY,
    reconcile: { status: "finalized", settlement: { input: "1", output: "0.5" } },
  });
  assert.equal((await operationRoute({ runtime: settled, body: current("googlx") })).body.operationId, LEGACY);
});

test("legacy web recovery semantics are unchanged", async () => {
  const runtime = fixtureRuntime({
    unresolved: LEGACY,
    reconcile: { status: "expired", expiredUnsubmitted: true },
  });
  const { body } = await operationRoute({ runtime, body: current(), native: false });
  assert.equal(body.operationId, LEGACY);
  assert.ok(!runtime.calls.some(([name]) => name === "held"));
});
